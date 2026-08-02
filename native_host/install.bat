@echo off
setlocal enabledelayedexpansion
set "HOST_DIR=%~dp0"
set "MANIFEST=%APPDATA%\meeting-translator\manifest.json"

echo ============================================================
echo   Meeting Translator - Native Messaging Host Installer
echo ============================================================
echo.

:: Create manifest directory
if not exist "%APPDATA%\meeting-translator" mkdir "%APPDATA%\meeting-translator"

:: Create manifest JSON (uses native_host.bat as launcher — most reliable on Windows)
echo Creating native messaging manifest...
(
echo {
echo   "name": "com.meetingtranslator.native_host",
echo   "description": "Meeting Translator server launcher",
echo   "path": "%HOST_DIR:\=\\%native_host.bat",
echo   "type": "stdio",
echo   "allowed_origins": [
echo     "chrome-extension://bbebgjongifoafaooilgghpnjopemhig/"
echo   ]
echo }
) > "%MANIFEST%"

echo Manifest: %MANIFEST%

:: Register in Windows registry
echo.
echo Registering in Windows registry...

reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.meetingtranslator.native_host" /ve /d "%MANIFEST%" /f >nul 2>&1
if !errorlevel! equ 0 (
    echo   [OK] Chrome
) else (
    echo   [FAIL] Chrome - try running as Administrator
)

reg add "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.meetingtranslator.native_host" /ve /d "%MANIFEST%" /f >nul 2>&1
if !errorlevel! equ 0 (
    echo   [OK] Edge
) else (
    echo   [FAIL] Edge
)

echo.
echo Done! The extension can now start/stop the server automatically.
echo.
pause
