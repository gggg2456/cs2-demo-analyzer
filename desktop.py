"""Desktop entry: Flask in a background thread + a native pywebview window (no console).

Boot sequence:
  1. open app_debug.log next to the exe (or project root when running from source)
  2. start Flask in a daemon thread
  3. poll http://127.0.0.1:8765/api/health until it answers 200
  4. only then create the window (never navigate into a dead server)
  5. on timeout -> native message box + log traceback
"""
import ctypes
import logging
import os
import socket
import sys
import threading
import time
import traceback
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else HERE
SERVER_DIR = HERE / "server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

HOST = "127.0.0.1"
PORT = int(os.environ.get("CS2_APP_PORT", "8765"))
URL = f"http://{HOST}:{PORT}/"
LOG_FILE = BASE / "app_debug.log"

logging.basicConfig(
    filename=str(LOG_FILE), level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(threadName)s] %(message)s", encoding="utf-8",
)
log = logging.getLogger("desktop")
log.info("=" * 60)
log.info("desktop boot: frozen=%s exe=%s base=%s", getattr(sys, "frozen", False), sys.executable, BASE)


def _dialog(title: str, text: str) -> None:
    if os.environ.get("CS2_NO_DIALOG") == "1":   # headless diagnostics
        log.error("dialog suppressed: %s", text.splitlines()[0] if text else "")
        return
    try:
        ctypes.windll.user32.MessageBoxW(None, text, title, 0x10)
    except Exception:
        log.exception("message box failed")


def _health(timeout=0.8):
    try:
        with socket.create_connection((HOST, PORT), timeout=timeout) as s:
            s.sendall(b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            return b"200" in s.recv(128)
    except OSError:
        return False


def serve():
    try:
        probe = socket.socket()
        try:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind((HOST, PORT))
        except OSError as exc:
            log.exception("port %s is already in use (%s)", PORT, exc)
            raise
        finally:
            probe.close()
        log.info("importing flask app")
        import app as server_app
        log.info("flask app imported %s", getattr(server_app, "app", None))
        server_app.app.run(host=HOST, port=PORT, threaded=True, use_reloader=False,
                           debug=False, use_debugger=False)
    except Exception:
        log.exception("flask thread crashed")
        raise


def wait_ready(seconds=20.0):
    """Poll the health endpoint; opening the window before this is what caused
    ERR_CONNECTION_REFUSED."""
    t0 = time.time()
    while time.time() - t0 < seconds:
        if _health():
            log.info("backend ready after %.2fs", time.time() - t0)
            return True
        time.sleep(0.15)
    log.error("backend NOT ready after %.1fs", seconds)
    return False


def main():
    if _health(0.3):
        log.info("backend already running, reusing it")
    else:
        threading.Thread(target=serve, daemon=True).start()
        if not wait_ready():
            tail = ""
            try:
                tail = "\n".join(LOG_FILE.read_text(encoding="utf-8", errors="replace").splitlines()[-12:])
            except OSError:
                pass
            _dialog("CS2 Demo Analyzer", f"后端启动失败，请查看：\n{LOG_FILE}\n\n{tail}")
            return

    try:
        import webview
    except Exception:
        log.exception("pywebview missing -> browser fallback")
        webbrowser.open(URL)
        while True:
            time.sleep(3600)

    try:
        log.info("creating window %s", URL)
        webview.create_window(
            "CS2 Demo Analyzer", URL,
            width=1280, height=800, min_size=(980, 640),
            background_color="#070b11", text_select=True,
        )
        webview.start(debug=False)
        log.info("window closed")
    except Exception:
        log.exception("window failed -> browser fallback")
        webbrowser.open(URL)
        while True:
            time.sleep(3600)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        log.exception("fatal boot error")
        _dialog("CS2 Demo Analyzer", f"启动失败：\n{LOG_FILE}")
        raise