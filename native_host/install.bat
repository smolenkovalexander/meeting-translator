@echo off
setlocal enabledelayedexpansion
set "HOST_DIR=%~dp0"
set "MANIFEST=%APPDATA%\meeting-translator\manifest.json"

echo ============================================================
echo   Meeting Translator - Native Messaging Host Installer
echo ============================================================
echo.

:: Find Python executable (use pythonw.exe — no console window, works better with native messaging)
set "PYTHON_EXE="
for /f "tokens=*" %%i in ('where python 2^>nul') do (
    if not defined PYTHON_EXE set "PYTHON_EXE=%%i"
)
if not defined PYTHON_EXE (
    echo ERROR: Python not found in PATH!
    pause
    exit /b 1
)
:: Use pythonw.exe instead of python.exe for native messaging compatibility
set "PYTHON_EXE=%PYTHON_EXE:python.exe=pythonw.exe%"
echo Python: %PYTHON_EXE%

:: Create manifest directory
if not exist "%APPDATA%\meeting-translator" mkdir "%APPDATA%\meeting-translator"

:: Create manifest JSON
echo Creating native messaging manifest...
(
echo {
echo   "name": "com.meetingtranslator.native_host",
echo   "description": "Meeting Translator server launcher",
echo   "path": "%PYTHON_EXE:\=\\%",
echo   "type": "stdio",
echo   "args": [
echo     "-u",
echo     "%HOST_DIR:\=\\%native_host.py"
echo   ],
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
