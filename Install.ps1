$ErrorActionPreference='Stop'
$base=Join-Path $env:LOCALAPPDATA 'DiscordPhoenix\sunbird'
$plugin=Join-Path $base 'plugins\VoiceRadar.js'
$dir=Join-Path $env:LOCALAPPDATA 'VoiceRadarWindow'
$exe=Join-Path $dir 'VoiceRadarWindow.exe'
$keyFile=Join-Path $dir 'window.key'
$utf8=New-Object System.Text.UTF8Encoding($false)
$src=[IO.File]::ReadAllText("$PSScriptRoot\VoiceRadar.js")
if(!$src.Contains('__LOCAL_WINDOW_KEY__')){throw 'Wrong template'}
$backup=Join-Path $dir ('backup-'+(Get-Date -Format yyyyMMdd-HHmmss))
New-Item $backup -ItemType Directory -Force | Out-Null
foreach($file in @($plugin,$exe)){
 if(Test-Path $file){Copy-Item $file $backup}
}
if(!(Test-Path $keyFile)){
 $bytes=New-Object byte[] 32
 $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
 try{$rng.GetBytes($bytes)}finally{$rng.Dispose()}
 [IO.File]::WriteAllText($keyFile,[BitConverter]::ToString($bytes).Replace('-',''),$utf8)
}
$key=[IO.File]::ReadAllText($keyFile)
if($key -cnotmatch '^[A-F0-9]{64}$'){throw 'Invalid local key file'}
foreach($dll in 'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll'){
 Copy-Item (Join-Path $PSScriptRoot $dll) $dir -Force
}
Copy-Item "$PSScriptRoot\VoiceRadarWindow.exe"  $exe -Force
[IO.File]::WriteAllText($plugin,$src.Replace('__LOCAL_WINDOW_KEY__',$key),$utf8)
Write-Output "Installed. Backup: $backup"
