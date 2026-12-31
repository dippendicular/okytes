# Okytes browser integration

## Download a built extension

GitHub Releases package `Okytes-Chrome-extension.zip` with compiled browser files.
Users do not need build tools. Follow [the installation guide](INSTALLATION.md)
or the release's `BROWSER-INSTALLATION.md`. This distribution still requires
Chrome Developer mode; the desktop registers its bundled native host on launch.
Store publication is a separate step.

<img width="360" alt="Okytes" src="../assets/images/brand/okytes_logo_transperant.png" />

Browser integration requires the installed Okytes desktop app and its separately
registered native host. If the app is closed when a download is captured, the
host opens it and waits up to 25 seconds. The host forwards captures over authenticated per-user
IPC; it does not run downloads. Closing the browser or killing its host after
acceptance leaves the desktop transfer running.

## Build

From the repository root:

```sh
cargo build -p okytes-native-host --locked
cargo test -p okytes-browser-bridge --lib --locked
```

The bridge's Rust tests regenerate the shared TypeScript protocol definitions.
From `extensions`:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

Load `extensions/dist/chromium` through **Load unpacked** on the browser's extension
management page. In Firefox use **about:debugging → This Firefox → Load Temporary
Add-on**, selecting `extensions/dist/firefox/manifest.json`. Temporary Firefox
installation lasts for that browser session; signing/store distribution is separate.

## Native-host registration

Released desktop packages register their bundled native host automatically on
every launch. The packaged Chromium extension has the fixed ID
`lodlcbjagldkbkplgkhmhklfgpbgmpfb`, which the desktop allowlists together with
the Firefox ID `okytes@okytes.org`.

The manual command below is only needed for development builds or a deliberately
changed extension ID.

Keep the built executable in a stable location. The manifest records its absolute
path, so moving it requires re-running installation. On Windows:

```powershell
.\target\debug\okytes-native-host.exe install --chromium-id YOUR_32_CHARACTER_EXTENSION_ID
```

On Linux/macOS:

```sh
./target/debug/okytes-native-host install --chromium-id YOUR_32_CHARACTER_EXTENSION_ID
```

Repeat `--chromium-id` for distinct unpacked, Chrome Web Store or Edge Add-ons IDs.
Obtain the actual ID from the browser; no wildcard origin is accepted. Firefox
uses `okytes@okytes.org` by default, matching its manifest. `--firefox-id` overrides
registration for a deliberately changed Firefox manifest ID.

Installation creates a private token in the desktop profile and per-user host
manifests. It registers HKCU Chrome/Edge/Mozilla keys on Windows, Chrome/Chromium
and Mozilla user paths on Linux, and Chrome/Edge/Mozilla Application Support paths
on macOS. Custom Linux browser configuration paths and additional Chromium brands
may need the generated manifest copied to that browser's native-host directory.

Restart Okytes after provisioning the host. Desktop and host must use the same
profile. Their defaults use `org.okytes.desktop` in platform application data;
`OKYTES_DATA_DIR` can select an absolute custom profile. For a browser-spawned host
to inherit that override, launch the test browser from the same environment.

## Use

Open the extension popup to send one link or collect up to 100 page links for
review. Link/file context-menu capture falls back to a browser download if Okytes
is unavailable. Page collection through its context-menu action sends a bounded
batch; popup collection provides review before sending.

Automatic capture is off by default. Turn it on from the popup switch or
Settings. The toolbar badge shows ✓ when Okytes accepts a download and ! with a
reason in its tooltip when it does not (the browser then keeps the download).
Diagnostics in the extension's service-worker console name only the host, never
the full URL.

Configure automatic capture rules through Settings. Deny domains take precedence over
allow domains; domain matching includes proper subdomains, not substring matches.
Type rules use filename extensions. Unknown sizes bypass size-constrained rules.
All automatic capture skips private browsing and extension-created downloads.

**Allow this site** grants optional session/request access for one origin. Reload
the page to enable Alt-click bypass. Cookies and allowlisted observed headers are
handed off in memory for one job. A desktop restart loses those session values;
jobs that used cookies or an authorization header then need a new browser capture,
which continues the same job when the server still offers the same file. Other jobs
resume without the browser.

The popup lists the **Videos on this page**; the toolbar icon shows how many there
are. Open a video to see its qualities and choose one to download it. It finds
plain video files, HLS/DASH streams and single YouTube videos. Other players that
assemble the video in script offer no address to download. The extension settings
can also put a **Download video** button on the video itself.

For YouTube the extension sends only the page address, title and chosen quality.
The app fetches the video without your browser cookies, so private and
age-restricted videos fail. Download only what you own or may copy: YouTube's
terms do not allow downloads in general, and the Chrome Web Store may refuse
extensions that help with them.

`.m3u8` and `.mpd` links sent from the box become HLS/DASH jobs too. Okytes validates the manifest and
selected segments, supports VOD and authorized AES-128 HLS, and refuses DRM,
live streams and unsupported assembly formats. Automatic ordinary URL capture
does not reinterpret arbitrary files as media.
Required permissions cover native messaging, downloads, menus, rule storage and
user-selected tab scripting. Cookies and request observation require optional
site access; there is no required blanket host grant.

## Supported browsers

| Browser | Status |
|---|---|
| Chrome, Edge and other Chromium browsers (120+) | Supported. Brave, Opera and Vivaldi may need the host manifest copied to their own native-messaging folder. |
| Firefox 128+ | Supported (temporary or self-signed installation). |
| Safari | Not supported in 0.0.2. |

Automatic capture uses the browser's downloads API. It cannot see downloads the
browser does not start (for example, streams played in a page), private-window
downloads, `blob:` or `data:` links, or downloads started by other extensions.
For those, use the right-click menu, the popup or Okytes' own **Add downloads**.

## Troubleshooting

The toolbar badge shows ✓ when Okytes accepts a download and ! when it does
not; hover over the icon for the reason. Browser downloads always continue if
Okytes cannot take them.

| Message | What to do |
|---|---|
| Okytes browser host is not installed | Launch the Okytes desktop app once; it registers the host. |
| The Okytes browser host closed the connection | Try again. If it persists, this extension's ID is not registered (see Native-host registration). |
| Okytes is not running | Open the desktop app. If it does not open by itself, reinstall Okytes so the app and its host are in one folder. |
| Okytes could not create this download | Check the default download folder in Okytes Settings. |
| Okytes did not answer in time | The browser keeps the download. The extension retries once with the same request ID, so Okytes never creates a duplicate. |

Links that need a website sign-in work best with **Allow this site** enabled,
which hands that site's cookies to Okytes for one job. If a signed link later
expires during the download, use **Refresh link** in Okytes.

## Verification limits

Rust and mocked-browser tests cover protocol validation, authentication, replay,
bounded framing, durable handoff, disconnect isolation and fallback. Native
browser results and tested versions are recorded in the M3 report; building a
manifest alone does not establish browser compatibility. Safari, store publication
and platform installers/signing are outside this milestone.

On Windows, build the desktop and `desktop_fixture` example, then run
`node scripts/chrome-e2e.mjs` from this directory for installed-Chrome verification.
The script uses an isolated profile and temporary per-user native-host registration,
backs up existing keys and restores them afterward. It enables unsafe extension
debugging only in that test browser process. `OKYTES_CHROME` selects a different
Chrome executable. The Rust protocol source is
[protocol.rs](../crates/browser-bridge/src/protocol.rs).
