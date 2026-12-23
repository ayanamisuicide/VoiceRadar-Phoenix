$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
function Invoke-BuildStep {
    $exe, $paramsList = $args
    & $exe @paramsList
    if ($LASTEXITCODE) { throw "Build step failed ($exe)" }
}
try {
    $rev = '743cde450a8df6b39768ae1a7cfce1260c257b9e'
    if (!(Test-Path .\hcs)) {
        Invoke-BuildStep git @('clone','--filter=blob:none','--no-checkout','https://github.com/DavidHiFi/sunbird.git','hcs')
        Invoke-BuildStep git @('-C','hcs','checkout','--detach',$rev)
    }
    if ((git -C hcs rev-parse HEAD) -ne $rev) { throw 'Unexpected SDK revision' }
    Invoke-BuildStep rustup @('target','add','wasm32-unknown-unknown')
    Invoke-BuildStep cargo @('build','--manifest-path','hcs/Cargo.toml','--locked','-p','plugin-pack')
    Invoke-BuildStep npm.cmd @('install','--prefix','tools','binaryen@134.0.0','--ignore-scripts','--no-audit','--no-fund')
    $env:WASM_OPT = "$PWD\tools\node_modules\.bin\wasm-opt.cmd"
    $dir = "$env:LOCALAPPDATA\VoiceRadarWindow"
    New-Item $dir, '.\bridge\dist' -ItemType Directory -Force | Out-Null
    $path = Join-Path $dir 'voice.key'
    if (!(Test-Path $path)) {
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        $bytes = New-Object byte[] 32
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        [IO.File]::WriteAllText($path,[BitConverter]::ToString($bytes).Replace('-',''))
    }
    $env:RADAR_LOCAL_KEY = [IO.File]::ReadAllText($path).Trim()
    if ($env:RADAR_LOCAL_KEY -cnotmatch '^[A-F0-9]{64}$') { throw 'Invalid voice.key' }
    Invoke-BuildStep '.\hcs\target\debug\plugin-pack.exe' @('bridge/radar-voice','--out','bridge/dist')
} finally {
    Remove-Item Env:RADAR_LOCAL_KEY, Env:WASM_OPT -ErrorAction SilentlyContinue
    Pop-Location
}
