$ErrorActionPreference='Stop'
$base=Join-Path $env:LOCALAPPDATA 'DiscordPhoenix\sunbird'
$plugin=Join-Path $base 'plugins\VoiceRadar.js'
$dir=Join-Path $env:LOCALAPPDATA 'VoiceRadarWindow'
$forkSource=Join-Path $PSScriptRoot 'Sunbird-Radar\phoenix.dll'
$forkDir=Join-Path $dir 'Sunbird-Radar'
$forkDll=Join-Path $forkDir 'phoenix.dll'
$launcher=Join-Path $dir 'Discord + VoiceRadar.cmd'
$exe=Join-Path $dir 'VoiceRadarWindow.exe'
$keyFile=Join-Path $dir 'window.key'
$utf8=New-Object System.Text.UTF8Encoding($false)
$src=[IO.File]::ReadAllText("$PSScriptRoot\VoiceRadar.js")
if(!$src.Contains('__LOCAL_WINDOW_KEY__')){throw 'Wrong template'}
$changes=@()
foreach($name in 'Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll','VoiceRadarWindow.exe'){
 $source=Join-Path $PSScriptRoot $name
 $target=Join-Path $dir $name
 if(!(Test-Path -LiteralPath $source -PathType Leaf)){throw "Missing $name"}
 if(Test-Path -LiteralPath $target){
  if((Get-FileHash -LiteralPath $source).Hash -eq (Get-FileHash -LiteralPath $target).Hash){continue}
 }
 $changes+=$name
}
$targets=@($plugin,$launcher)
foreach($name in $changes){$targets+=(Join-Path $dir $name)}
if(Test-Path -LiteralPath $forkSource -PathType Leaf){$targets+=$forkDll}
foreach($target in $targets){
 if(Test-Path -LiteralPath $target){
  try{[IO.File]::Open($target,'Open','Write','None').Dispose()}
  catch{throw "File busy or not writable: $target. Quit VoiceRadar from the tray and retry."}
 }
}
$backup=Join-Path $dir ('backup-'+(Get-Date -Format yyyyMMdd-HHmmss))
New-Item $backup -ItemType Directory -Force | Out-Null
New-Item (Split-Path $plugin) -ItemType Directory -Force | Out-Null
foreach($file in $targets){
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
foreach($name in $changes){
 Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $dir -Force
}
[IO.File]::WriteAllText($plugin,$src.Replace('__LOCAL_WINDOW_KEY__',$key),$utf8)
if(Test-Path -LiteralPath $forkSource -PathType Leaf){
 New-Item $forkDir -ItemType Directory -Force | Out-Null
 Copy-Item -LiteralPath $forkSource -Destination $forkDll -Force
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Sunbird + VoiceRadar.cmd') -Destination $launcher -Force
$soundDir=Join-Path $dir 'Sounds'
foreach($tone in 'join','leave','stream','move','alert'){
 $inputSound=Join-Path $PSScriptRoot "Sounds\$tone.wav"
 if(Test-Path -LiteralPath $inputSound -PathType Leaf){
  New-Item -ItemType Directory -Force -Path $soundDir | Out-Null
  Copy-Item -LiteralPath $inputSound -Destination $soundDir -Force
 }
}
Write-Output "Installed. Backup: $backup"
