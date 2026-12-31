# One-click Windows release build (unsigned).
# Produces target\release\windows_release with the NSIS installer (.exe), the
# MSI, a portable ZIP and the standalone tool executables.
#
# Usage (from anywhere):  powershell -ExecutionPolicy Bypass -File dev-tools\scripts\build-windows.ps1
# Options:  -SkipInstall  skip pnpm installs   -Arm64  build for aarch64-pc-windows-msvc
#           -UpdateKey <file>  sign for automatic updates and write latest.json. Create
#           the key once: pnpm --dir apps/desktop exec tauri signer generate -w <file>
param([switch]$SkipInstall, [switch]$Arm64, [string]$UpdateKey)
$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Set-Location $root
$target = if ($Arm64) { "aarch64-pc-windows-msvc" } else { "x86_64-pc-windows-msvc" }
$release = Join-Path $root "target\$target\release"
$out = Join-Path $root "target\release\windows_release"

function Step($name) { Write-Host "`n==> $name" -ForegroundColor Cyan }
# Windows PowerShell 5.1 does not stop on failing native commands; check exit codes.
function Run {
    # pnpm installs a pnpm.ps1 shim that mangles splatted arguments ("--dir x"
    # arrives as one option); call the .cmd shim instead.
    $exe = if ($args[0] -eq "pnpm") { "pnpm.cmd" } else { $args[0] }
    [string[]]$rest = @($args | Select-Object -Skip 1)
    & $exe @rest
    if ($LASTEXITCODE -ne 0) { throw "Command failed ($LASTEXITCODE): $($args -join ' ')" }
}

Step "Checking tools"
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    # Fall back to the toolchain kept inside the repository, when present.
    $local = Join-Path $root ".tools\cargo\bin\cargo.exe"
    if (-not (Test-Path $local)) { throw "Rust is not installed. Install rustup from https://rustup.rs" }
    $env:CARGO_HOME = Join-Path $root ".tools\cargo"
    $env:RUSTUP_HOME = Join-Path $root ".tools\rustup"
    $env:PATH = "$(Join-Path $root '.tools\cargo\bin');$env:PATH"
}
foreach ($tool in "node", "pnpm") {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is required (Node.js 24 and pnpm 11)." }
}
Run rustup target add $target
$env:UPDATE_SIGNING_ENABLED = "false"
if ($UpdateKey) {
    if (-not (Test-Path $UpdateKey) -or -not (Test-Path "$UpdateKey.pub")) { throw "Update key or its .pub file not found: $UpdateKey" }
    $env:UPDATE_SIGNING_ENABLED = "true"
    $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw $UpdateKey).Trim()
    $env:OKYTES_UPDATE_PUBLIC_KEY = (Get-Content -Raw "$UpdateKey.pub").Trim()
    if ($null -eq $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
        $secret = Read-Host "Password of the update key" -AsSecureString
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (New-Object System.Net.NetworkCredential("", $secret)).Password
    }
}

Step "Preparing vendored sources and web assets"
Run node dev-tools/scripts/prepare-vendor.mjs
if (-not $SkipInstall) { Run pnpm --dir apps/desktop install --frozen-lockfile }
Run pnpm --dir apps/desktop build:quick

Step "Building companion programs (CLI, daemon, browser host)"
Run cargo build --release --locked --target $target -p okytes-cli -p okytes-daemon -p okytes-native-host
Run node packaging/companions.mjs $release $target
Step "Fetching the video tools (yt-dlp, Deno, FFmpeg)"
Run node packaging/video-tools.mjs $target
Run node packaging/configure.mjs windows .tools-release.json

Step "Building the desktop app, NSIS installer and MSI"
# A bare -- is swallowed by PowerShell's argument parser; quote it.
Run pnpm --dir apps/desktop exec tauri build --target $target `
    --config "$root\packaging\windows\tauri.json" --config "$root\.tools-release.json" '--' --locked

Step "Building server tools (MCP and cloud)"
Run cargo build --release --locked --target $target -p okytes-mcp -p okytes-cloud

Step "Creating the portable ZIP"
$portable = Join-Path $root "portable"
if (Test-Path $portable) { Remove-Item $portable -Recurse -Force }
Run node packaging/stage.mjs $release portable $target

Step "Collecting into $out"
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item "$release\bundle\nsis\*.exe" $out
Copy-Item "$release\bundle\msi\*.msi" $out
Compress-Archive -Path "$portable\*" -DestinationPath (Join-Path $out "Okytes-portable-$target.zip") -Force
foreach ($exe in "okytes-cli", "okytes-daemon", "okytes-mcp", "okytes-cloud") {
    Copy-Item "$release\$exe.exe" $out
}
Remove-Item $portable -Recurse -Force
if ($UpdateKey) {
    Step "Writing the signed update feed"
    Copy-Item "$release\bundle\nsis\*.sig" $out
    Copy-Item "$release\bundle\msi\*.sig" $out
    Run node packaging/update-feed.mjs $out $(if ($Arm64) { "windows-aarch64" } else { "windows-x86_64" })
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
}

Get-ChildItem $out | Format-Table Name, @{ n = "Size (MB)"; e = { [math]::Round($_.Length / 1MB, 1) } } -AutoSize
Write-Host "Done. Installers are unsigned; Windows SmartScreen will warn when they run." -ForegroundColor Green
