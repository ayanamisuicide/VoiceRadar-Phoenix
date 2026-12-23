param([string]$Checkout = (Join-Path $PSScriptRoot 'sunbird-src'), [switch]$TestOnly)
$ErrorActionPreference = 'Stop'
$revision = '6d4f465473cb4c43996e3ddefa3337e1fa5c9082'
$patch = Join-Path $PSScriptRoot 'sunbird-voice.patch'
if (!(Test-Path -LiteralPath $Checkout)) {
    git clone --no-checkout https://github.com/sunbird-tools/sunbird.git $Checkout
    if ($LASTEXITCODE) { throw 'Could not clone Sunbird' }
    git -C $Checkout checkout --detach $revision
    if ($LASTEXITCODE) { throw 'Unable to check out pinned revision' }
}
if ((git -C $Checkout rev-parse HEAD) -ne $revision) { throw 'Unexpected Sunbird revision' }
Push-Location $Checkout
try {
    git apply --reverse --check $patch 2>$null
    if ($LASTEXITCODE) {
        git apply --check $patch
        if ($LASTEXITCODE) { throw 'Patch conflicts with local changes' }
        git apply $patch
        if ($LASTEXITCODE) { throw 'Cannot apply VoiceRadar patch' }
    }
    node --test crates/runtime/src/js/voice-state.test.cjs
    if ($LASTEXITCODE) { throw 'Voice state tests failed' }
    if (!$TestOnly) {
        if (!(Get-Command clang-cl -ErrorAction SilentlyContinue)) { throw 'Add LLVM bin to PATH for this shell' }
        $oldFlags = $env:CARGO_ENCODED_RUSTFLAGS
        try {
            $profilePath = $env:USERPROFILE
            $flags = @("--remap-path-prefix=$profilePath=/build",
                "--remap-path-prefix=$($profilePath.Replace('\','/'))=/build",
                "--remap-path-prefix=\\?\$profilePath=/build",
                "--remap-path-prefix=$((Get-Location).Path)=/src/sunbird")
            $env:CARGO_ENCODED_RUSTFLAGS = (@($oldFlags | Where-Object { $_ }) + $flags) -join [char]31
            cargo build --locked --profile dev-fast -j 3 -p phoenix-loader
        } finally { $env:CARGO_ENCODED_RUSTFLAGS = $oldFlags }
        if ($LASTEXITCODE) { throw 'Sunbird build failed' }
    }
} finally { Pop-Location }
