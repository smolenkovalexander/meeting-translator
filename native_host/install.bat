@echo off
chcp 65001 >nul
set "HOST_DIR=%~dp0"
set "MANIFEST=%APPDATA%\meeting-translator\manifest.json"

echo ============================================================
echo   Meeting Translator — Native Messaging Host Installer
echo ============================================================
echo.

:: Create manifest
echo Creating native messaging manifest...
mkdir "%APPDATA%\meeting-translator" 2>nul

(
echo {
echo   "name": "com.meetingtranslator.native_host",
echo   "description": "Meeting Translator server launcher",
echo   "path": "%HOST_DIR:\=\\%native_host.py",
echo   "type": "stdio",
echo   "allowed_origins": [
echo     "chrome-extension://*"
echo   ]
echo }
) > "%MANIFEST%"

:: Register in Windows registry
echo Registering in Windows registry...
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.meetingtranslator.native_host" /ve /d "%MANIFEST%" /f >nul 2>&1
reg add "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.meetingtranslator.native_host" /ve /d "%MANIFEST%" /f >nul 2>&1

echo.
echo Done! The extension can now start/stop the server automatically.
echo.
pause
