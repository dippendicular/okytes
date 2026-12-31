//! Platform boundary for private partial creation and no-follow opens.
use crate::error::EngineResult;
use std::{future::Future, path::Path, pin::Pin};
/// Platform file access implementation; OS flags stay outside core.
pub trait PartialFiles: Send + Sync {
    /// Create a unique partial with restrictive permissions.
    fn create(
        &self,
        path: &Path,
    ) -> Pin<Box<dyn Future<Output = EngineResult<tokio::fs::File>> + Send + '_>>;
    /// Give a new partial its final length, failing when the disk is too full.
    /// Writing at any offset afterwards must not wait for the space before it.
    fn reserve<'a>(
        &'a self,
        file: &'a tokio::fs::File,
        size: u64,
    ) -> Pin<Box<dyn Future<Output = std::io::Result<()>> + Send + 'a>> {
        Box::pin(file.set_len(size))
    }
    /// Undo what `reserve` left on a complete file. Best effort.
    fn settle<'a>(&'a self, _path: &'a Path) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
        Box::pin(async {})
    }
    /// Open an existing regular partial without following symlinks.
    fn open(
        &self,
        path: &Path,
    ) -> Pin<Box<dyn Future<Output = EngineResult<tokio::fs::File>> + Send + '_>>;
}
