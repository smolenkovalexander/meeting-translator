# Meeting Translator EN->RU

Real-time translation of online meetings (Teams, Zoom, Meet) from English to Russian using Gemini Live Translate API.

## Quick Setup (for AI agent)

This is a **Windows-only** project (WASAPI loopback audio capture).

### 1. Install dependencies
```bash
cd meeting-translator
pip install -r backend/requirements.txt
```

### 2. Set up Gemini API key
```bash
cp backend/.env.example backend/.env
# Edit backend/.env and add GEMINI_API_KEY=your_key
# Get free key: https://aistudio.google.com/apikey
```

### 3. Run
```bash
python backend/main.py
```
Open http://localhost:8000

### 4. Chrome Extension (optional, for better audio capture)
```bash
# In Chrome:
# 1. Open chrome://extensions
# 2. Enable Developer mode
# 3. Load unpacked -> select meeting-translator/extension folder

# Install native messaging host:
native_host/install.bat
```

## Architecture

```
[System Audio / Browser Tab]
        |
        v
[audio_capture.py] -- WASAPI loopback --> PCM chunks (16kHz mono)
        |                                    OR
        |                    [Chrome Extension] -- tabCapture --> PCM
        v
[gemini_translator.py] -- Gemini Live Translate API (WebSocket)
        |
        v
[FastAPI / WebSocket] --> browser: subtitles (EN | RU)
```

## Key files

| File | Purpose |
|---|---|
| `backend/main.py` | FastAPI server, WebSocket, API endpoints |
| `backend/audio_capture.py` | WASAPI loopback audio capture (Windows) |
| `backend/gemini_translator.py` | Gemini Live Translate API client |
| `backend/.env.example` | Template for API key config |
| `frontend/index.html` | Web UI with dual subtitles |
| `extension/` | Chrome extension for tab audio capture |
| `native_host/install.bat` | Install native messaging host for extension |
| `start.bat` | Quick launcher |
| `docs/lessons-learned.md` | Architecture insights, bugs, fix history |

## Troubleshooting

| Problem | Solution |
|---|---|
| No loopback devices | Install VB-Cable |
| "GEMINI_API_KEY not set" | Create backend/.env |
| No translation | Check internet, API key validity |
| Chrome host not starting | Run native_host/install.bat, restart Chrome |
| "Specified native messaging host not found" | Chrome caches registry — close ALL Chrome processes and restart |
