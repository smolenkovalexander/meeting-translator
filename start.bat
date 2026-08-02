@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================================
echo   Meeting Translator EN-^>RU
echo   Gemini 3.5 Live Translate
echo ============================================================
echo.

:: Check .env
if not exist "backend\.env" (
    echo [!] WARNING: backend\.env not found!
    echo 1. Create backend\.env from backend\.env.example
    echo 2. Add GEMINI_API_KEY=your_key
    echo 3. Get key: https://aistudio.google.com/apikey
    echo.
    pause
    exit /b 1
)

:: Kill any existing server on port 8000
echo Checking for existing server on port 8000...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr :8000.*LISTENING 2^>nul') do (
    echo Killing old process PID %%a...
    taskkill /F /PID %%a >nul 2>&1
    timeout /t 2 /nobreak >nul
)

echo Starting server...
echo.
echo ============================================================
echo   Open http://localhost:8000 in your browser
echo   Click START ^> select a Chrome Tab ^> enable Share audio
echo ============================================================
echo.
start "" http://localhost:8000

C:\Python312\python.exe -u backend/main.py

pause
