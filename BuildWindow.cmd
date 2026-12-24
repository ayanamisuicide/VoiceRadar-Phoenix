@echo off
setlocal
cd /d "%~dp0"
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /win32icon:VoiceRadar.ico /resource:VoiceRadar.svg,VoiceRadar.svg /platform:x64 /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Core.dll /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll /resource:Radar.html,Radar.html /resource:Chime.wav,Chime.wav /out:VoiceRadarWindow.exe VoiceRadarWindow.cs
exit /b %errorlevel%
