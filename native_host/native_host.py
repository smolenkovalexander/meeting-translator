"""
Native Messaging host — запускает/останавливает Python backend по команде из расширения.
Протокол: JSON с 4-byte length prefix (little-endian) на stdin/stdout.
"""
import json
import os
import struct
import subprocess
import sys
import time
import traceback
from http.client import HTTPConnection
from pathlib import Path

# Debug logging to temp file
LOG_FILE = Path(os.environ.get('TEMP', '.')) / 'meeting_translator_host.log'

def debug(msg):
    try:
        with open(LOG_FILE, 'a', encoding='utf-8') as f:
            f.write(f"{time.strftime('%H:%M:%S')} {msg}\n")
    except Exception:
        pass

debug("Native host started")

BACKEND_DIR = Path(__file__).parent.parent / "backend"
BACKEND_SCRIPT = BACKEND_DIR / "main.py"
PYTHON_EXE = sys.executable

server_process = None


def read_message() -> dict | None:
    """Читает JSON-сообщение с 4-byte length prefix из stdin."""
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    msg_len = struct.unpack('<I', raw_len)[0]
    if msg_len == 0 or msg_len > 1024 * 1024:
        return None
    raw_msg = sys.stdin.buffer.read(msg_len)
    return json.loads(raw_msg.decode('utf-8'))


def send_message(msg: dict):
    """Отправляет JSON-сообщение с 4-byte length prefix в stdout."""
    data = json.dumps(msg, ensure_ascii=False).encode('utf-8')
    sys.stdout.buffer.write(struct.pack('<I', len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def start_server():
    global server_process
    if server_process and server_process.poll() is None:
        debug("Server already running")
        return {"status": "already_running"}

    debug("Starting server process...")

    try:
        server_process = subprocess.Popen(
            [PYTHON_EXE, str(BACKEND_SCRIPT)],
            cwd=str(BACKEND_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == 'win32' else 0,
        )
    except Exception as e:
        debug(f"Failed to start: {e}")
        return {"status": "error", "message": f"Failed to start: {e}"}

    # Wait for server to be ready
    for i in range(30):
        time.sleep(0.5)
        try:
            conn = HTTPConnection("localhost", 8000, timeout=2)
            conn.request("GET", "/api/status")
            resp = conn.getresponse()
            conn.close()
            if resp.status == 200:
                debug("Server ready")
                return {"status": "ok", "message": "Server started"}
        except Exception:
            pass

    debug("Server did not start in time")
    return {"status": "error", "message": "Server did not start within 15 seconds"}

def stop_server():
    global server_process
    if server_process:
        try:
            server_process.terminate()
            server_process.wait(timeout=5)
        except Exception:
            server_process.kill()
        server_process = None
        return {"status": "ok", "message": "Server stopped"}
    return {"status": "ok", "message": "Server was not running"}


def get_status():
    global server_process
    running = server_process is not None and server_process.poll() is None
    backend_ok = False
    if running:
        try:
            conn = HTTPConnection("localhost", 8000, timeout=2)
            conn.request("GET", "/api/status")
            resp = conn.getresponse()
            backend_ok = resp.status == 200
            conn.close()
        except Exception:
            pass
    return {
        "server_running": running,
        "backend_ok": backend_ok,
    }


# ---------------------------------------------------------------------------
# Main loop
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    debug("Main loop started, stdin: " + str(sys.stdin))
    try:
        while True:
            msg = read_message()
            if msg is None:
                debug("No more messages, exiting")
                break

            debug(f"Received: {msg.get('action', '?')}")
            action = msg.get("action", "")

            if action == "start":
                result = start_server()
            elif action == "stop":
                result = stop_server()
            elif action == "status":
                result = get_status()
            elif action == "ping":
                result = {"status": "pong"}
            else:
                result = {"status": "error", "message": f"Unknown action: {action}"}

            debug(f"Sending: {result.get('status', '?')}")
            send_message(result)
            debug("Done, exiting")
            break
    except Exception as e:
        debug(f"FATAL: {e}\n{traceback.format_exc()}")
        try:
            send_message({"status": "error", "message": str(e)})
        except Exception:
            pass
