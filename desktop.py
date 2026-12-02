"""Desktop entry: Flask in a background thread + a native pywebview window (no console)."""
import os
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVER_DIR = HERE / "server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

HOST = "127.0.0.1"
PORT = int(os.environ.get("CS2_APP_PORT", "8765"))
URL = f"http://{HOST}:{PORT}/"


def _health(timeout=0.8):
    try:
        with socket.create_connection((HOST, PORT), timeout=timeout) as s:
            s.sendall(b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            return b"200" in s.recv(64)
    except OSError:
        return False


def serve():
    import app as server_app
    server_app.app.run(host=HOST, port=PORT, threaded=True, use_reloader=False, debug=False)


def wait_ready(seconds=25):
    end = time.time() + seconds
    while time.time() < end:
        if _health():
            return True
        time.sleep(0.25)
    return False


def main():
    if _health(0.2):
        # already running (dev double-click) -> just show a window
        pass
    else:
        threading.Thread(target=serve, daemon=True).start()
        if not wait_ready():
            print("local engine did not become ready", flush=True)

    try:
        import webview
    except Exception as exc:  # pywebview missing -> fall back to the default browser
        print(f"pywebview unavailable ({type(exc).__name__}), opening browser", flush=True)
        webbrowser.open(URL)
        while True:
            time.sleep(3600)

    webview.create_window(
        "CS2 Demo Analyzer",
        URL,
        width=1280,
        height=800,
        min_size=(980, 640),
        background_color="#070b11",
        text_select=True,
    )
    try:
        webview.start(debug=False)
    except Exception as exc:
        print(f"window failed ({type(exc).__name__}: {exc}), opening browser", flush=True)
        webbrowser.open(URL)
        while True:
            time.sleep(3600)


if __name__ == "__main__":
    main()