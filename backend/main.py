"""
Meeting Translator — синхронный перевод онлайн-митингов EN->RU.
FastAPI сервер: аудио из браузера (getDisplayMedia) -> Gemini Live Translate -> субтитры.

Запуск:
    python main.py
    Открыть http://localhost:8000
"""

import asyncio
import base64
import json
import os
from pathlib import Path
from queue import Empty

from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse

# Загружаем .env из папки backend
env_path = Path(__file__).parent / ".env"
load_dotenv(env_path)

from audio_capture import SystemAudioCapture, list_all_input_devices
from gemini_translator import GeminiTranslator

# ---------------------------------------------------------------------------
# FastAPI приложение
# ---------------------------------------------------------------------------
app = FastAPI(title="Meeting Translator EN->RU")

# Глобальное состояние
_translator: GeminiTranslator | None = None
_capture: SystemAudioCapture | None = None
_bridge_task: asyncio.Task | None = None
_broadcast_task: asyncio.Task | None = None
_connected_clients: list[WebSocket] = []
_audio_source: str = "browser"  # "browser" или "system"


# ---------------------------------------------------------------------------
# Фоновые задачи
# ---------------------------------------------------------------------------
async def audio_bridge_system():
    """Мост: SystemAudioCapture -> GeminiTranslator (режим Stereo Mix)."""
    global _capture, _translator
    loop = asyncio.get_event_loop()
    sent_count = 0
    last_log = loop.time()

    while _capture and _capture.is_running:
        try:
            chunk = await loop.run_in_executor(None, lambda: _capture.queue.get(timeout=0.1))
            if _translator and _translator._running:
                await _translator.send_audio_chunk(chunk)
                sent_count += 1
                now = loop.time()
                if now - last_log > 5:
                    print(f"[Bridge] System audio: {sent_count} chunks")
                    last_log = now
        except Empty:
            await asyncio.sleep(0.05)
            continue
        except asyncio.CancelledError:
            break
        except Exception as e:
            print(f"[Bridge] Error: {e}")
            await asyncio.sleep(0.1)


async def broadcast_results():
    """Читает переводы из Gemini и отправляет всем клиентам."""
    global _translator, _connected_clients

    while _translator and _translator._running:
        try:
            result = await asyncio.wait_for(_translator.result_queue.get(), timeout=0.05)
            data = json.dumps(result.to_dict(), ensure_ascii=False)

            disconnected = []
            for ws in _connected_clients:
                try:
                    # Text (JSON) — always
                    await ws.send_text(data)
                    # Audio (binary PCM 24kHz) — if present
                    if result.audio_data and len(result.audio_data) > 0:
                        await ws.send_bytes(result.audio_data)
                except Exception:
                    disconnected.append(ws)

            for ws in disconnected:
                if ws in _connected_clients:
                    _connected_clients.remove(ws)
        except asyncio.TimeoutError:
            continue
        except asyncio.CancelledError:
            break
        except Exception as e:
            print(f"[Broadcast] Error: {e}")


# ---------------------------------------------------------------------------
# API: devices (сохраняем для диагностики)
# ---------------------------------------------------------------------------
@app.get("/api/devices")
async def get_devices():
    """Возвращает список доступных аудио-устройств."""
    devices = []
    for d in list_all_input_devices():
        devices.append({
            "index": d.index,
            "name": d.name,
            "sample_rate": d.sample_rate,
            "channels": d.channels,
            "is_loopback": d.is_loopback,
        })
    return {"devices": devices}


# ---------------------------------------------------------------------------
# API: translator control (режим browser-based audio)
# ---------------------------------------------------------------------------
@app.post("/api/start-browser")
async def start_translator_browser():
    """Запускает ТОЛЬКО Gemini транслятор (аудио придёт из браузера)."""
    global _translator, _broadcast_task, _audio_source

    if _translator:
        await _stop_all()

    _audio_source = "browser"
    _translator = GeminiTranslator(target_language="ru")
    await _translator.start()

    _broadcast_task = asyncio.create_task(broadcast_results())

    return {"status": "ok", "message": "Translator started (browser audio mode)",
            "audio_source": "browser"}


@app.post("/api/start-system")
async def start_translator_system(device_index: int | None = None):
    """Запускает транслятор + SystemAudioCapture (Stereo Mix)."""
    global _translator, _capture, _bridge_task, _broadcast_task, _audio_source

    if _translator:
        await _stop_all()

    _audio_source = "system"

    try:
        if device_index is not None:
            _capture = SystemAudioCapture(device_index=device_index)
        else:
            _capture = SystemAudioCapture()
        _capture.start()
    except Exception as e:
        return {"status": "error", "message": f"Audio capture failed: {e}"}

    _translator = GeminiTranslator(target_language="ru")
    await _translator.start()

    _bridge_task = asyncio.create_task(audio_bridge_system())
    _broadcast_task = asyncio.create_task(broadcast_results())

    return {"status": "ok", "message": "Translator started (system audio mode)",
            "audio_source": "system"}


@app.post("/api/stop")
async def stop_translator():
    """Останавливает транслятор."""
    try:
        await _stop_all()
        return {"status": "ok", "message": "Translator stopped"}
    except Exception as e:
        return {"status": "error", "message": str(e)}


@app.get("/api/status")
async def get_status():
    """Возвращает статус транслятора."""
    return {
        "running": _translator is not None and _translator._running,
        "capturing": (_capture is not None and _capture.is_running) or _audio_source == "browser",
        "clients": len(_connected_clients),
        "audio_source": _audio_source,
    }


async def _stop_all():
    global _translator, _capture, _bridge_task, _broadcast_task

    for task in [_bridge_task, _broadcast_task]:
        if task:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    _bridge_task = None
    _broadcast_task = None

    if _capture:
        _capture.stop()
        _capture = None

    if _translator:
        await _translator.stop()
        _translator = None


# ---------------------------------------------------------------------------
# WebSocket — аудио из браузера + трансляции обратно
# ---------------------------------------------------------------------------
@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    """
    WebSocket:
    - Получает аудио (base64 PCM) из браузера — отправляет в Gemini
    - Отправляет переводы обратно в браузер
    """
    global _translator

    await websocket.accept()
    _connected_clients.append(websocket)
    print(f"[WebSocket] Connected. Total: {len(_connected_clients)}")

    audio_sent = 0
    last_log = asyncio.get_event_loop().time()

    try:
        while True:
            # Принимаем текстовые ИЛИ бинарные сообщения
            data = await websocket.receive()

            if "text" in data:
                msg = json.loads(data["text"])
                msg_type = msg.get("type", "")

                if msg_type == "ping":
                    await websocket.send_text(json.dumps({"type": "pong"}))
                elif msg_type == "audio_start":
                    print("[WebSocket] Browser audio stream started")
                elif msg_type == "audio_stop":
                    print("[WebSocket] Browser audio stream stopped")

            elif "bytes" in data:
                # PCM аудио из браузера -> напрямую в Gemini (без очереди)
                if _translator and _translator._running:
                    await _translator.send_audio_chunk(data["bytes"])

    except WebSocketDisconnect:
        pass
    except Exception as e:
        print(f"[WebSocket] Error: {type(e).__name__}: {e}")
    finally:
        if websocket in _connected_clients:
            _connected_clients.remove(websocket)
        print(f"[WebSocket] Disconnected. Total: {len(_connected_clients)}")


# ---------------------------------------------------------------------------
# Статика
# ---------------------------------------------------------------------------
FRONTEND_DIR = Path(__file__).parent.parent / "frontend"


@app.get("/")
async def index():
    return FileResponse(FRONTEND_DIR / "index.html")


@app.get("/{filename}")
async def serve_static(filename: str):
    """Отдаёт статические файлы (JS, CSS) из frontend/."""
    file_path = FRONTEND_DIR / filename
    if file_path.exists() and file_path.is_file():
        mime = "application/javascript" if filename.endswith(".js") else None
        return FileResponse(file_path, media_type=mime)
    if filename == "favicon.ico":
        from fastapi.responses import Response
        return Response(status_code=204)  # No Content
    return FileResponse(FRONTEND_DIR / "index.html")





# ---------------------------------------------------------------------------
# Точка входа
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn

    print("=" * 60)
    print("  Meeting Translator EN->RU")
    print("  Gemini 3.5 Live Translate")
    print("=" * 60)

    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        print("\n  WARNING: GEMINI_API_KEY is not set!")
        print("  1. Create backend/.env from backend/.env.example")
        print("  2. Add GEMINI_API_KEY=your_key")
        print("  3. Get key: https://aistudio.google.com/apikey\n")

    uvicorn.run(app, host="0.0.0.0", port=8000, log_level="info")
