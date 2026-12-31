//! Native partial access; permissions and no-follow flags stay outside core.
use okytes_core::{
    error::{EngineError, EngineResult},
    files::PartialFiles,
};
use std::{future::Future, path::Path, pin::Pin};
/// Local private partial-file adapter.
pub struct LocalFiles;
impl LocalFiles {
    fn access(
        path: &Path,
        create: bool,
    ) -> Pin<Box<dyn Future<Output = EngineResult<tokio::fs::File>> + Send>> {
        let path = path.to_owned();
        Box::pin(async move {
            let location = path.clone();
            let result = tokio::task::spawn_blocking(move || -> std::io::Result<std::fs::File> {
                let mut options = std::fs::OpenOptions::new();
                options.read(true).write(true).create_new(create);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options
                        .mode(0o600)
                        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::OpenOptionsExt;
                    options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
                }
                let file = options.open(&path)?;
                let metadata = file.metadata()?;
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if metadata.file_attributes() & 0x400 != 0 {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::InvalidInput,
                            "partial path is a reparse point",
                        ));
                    }
                }
                if !metadata.is_file() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        "partial is not a regular file",
                    ));
                }
                Ok(file)
            })
            .await
            .map_err(|e| EngineError::Scheduler(e.to_string()))?;
            Ok(tokio::fs::File::from_std(result.map_err(|source| {
                EngineError::FileIo {
                    path: location,
                    source,
                }
            })?))
        })
    }
}
/// NTFS zero-fills everything before the first write at a far offset, which
/// stalls a download for seconds per gigabyte. A sparse file skips that.
#[cfg(windows)]
fn set_sparse(file: &std::fs::File, sparse: bool) -> std::io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::{Ioctl::FSCTL_SET_SPARSE, IO::DeviceIoControl};
    let request = u8::from(sparse);
    let mut returned = 0;
    // SAFETY: the handle is open for the whole call, which is synchronous; the
    // input is one readable byte (FILE_SET_SPARSE_BUFFER) and there is no output.
    let done = unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            FSCTL_SET_SPARSE,
            std::ptr::from_ref(&request).cast(),
            1,
            std::ptr::null_mut(),
            0,
            &mut returned,
            std::ptr::null_mut(),
        )
    };
    if done == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}
impl PartialFiles for LocalFiles {
    #[cfg(windows)]
    fn reserve<'a>(
        &'a self,
        file: &'a tokio::fs::File,
        size: u64,
    ) -> Pin<Box<dyn Future<Output = std::io::Result<()>> + Send + 'a>> {
        Box::pin(async move {
            let file = file.try_clone().await?.into_std().await;
            tokio::task::spawn_blocking(move || {
                // A sparse file would only notice a full disk halfway through.
                file.set_len(size)?;
                file.set_len(0)?;
                // FAT drives and some shares have no sparse files.
                if let Err(error) = set_sparse(&file, true) {
                    tracing::debug!(%error, "partial file is not sparse");
                }
                file.set_len(size)
            })
            .await
            .map_err(std::io::Error::other)?
        })
    }
    /// Windows refuses to mount a disk image that is still marked sparse.
    #[cfg(windows)]
    fn settle<'a>(&'a self, path: &'a Path) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            let Ok(file) = Self::access(path, false).await else {
                return;
            };
            let file = file.into_std().await;
            let _ = tokio::task::spawn_blocking(move || {
                use std::os::windows::fs::MetadataExt;
                if file.metadata()?.file_attributes() & 0x200 != 0 {
                    set_sparse(&file, false)?;
                }
                Ok::<_, std::io::Error>(())
            })
            .await;
        })
    }
    fn create(
        &self,
        path: &Path,
    ) -> Pin<Box<dyn Future<Output = EngineResult<tokio::fs::File>> + Send + '_>> {
        Self::access(path, true)
    }
    fn open(
        &self,
        path: &Path,
    ) -> Pin<Box<dyn Future<Output = EngineResult<tokio::fs::File>> + Send + '_>> {
        Self::access(path, false)
    }
}
