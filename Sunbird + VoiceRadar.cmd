@echo off
setlocal
cd /d "%LOCALAPPDATA%"
for %%F in ("Sunbird\sunbird.exe" "DiscordPhoenix\sunbird\plugins\VoiceRadar.js" "VoiceRadarWindow\VoiceRadarWindow.exe" "VoiceRadarWindow\window.key") do (
  if not exist "%%~F" (
    echo Missing file: %%~fF
    pause
    exit /b 1
  )
)
start "" /D "%LOCALAPPDATA%\VoiceRadarWindow" "%LOCALAPPDATA%\VoiceRadarWindow\VoiceRadarWindow.exe"
if exist "%LOCALAPPDATA%\VoiceRadarWindow\Sunbird-Radar\phoenix.dll" (
start "" /D "%LOCALAPPDATA%\Sunbird" "%LOCALAPPDATA%\Sunbird\sunbird.exe" "%LOCALAPPDATA%\VoiceRadarWindow\Sunbird-Radar\phoenix.dll"
) else (
start "" /D "%LOCALAPPDATA%\Sunbird" "%LOCALAPPDATA%\Sunbird\sunbird.exe"
)
