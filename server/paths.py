"""Resource / data paths that work both from source and inside a PyInstaller bundle.

- Read-only resources (frontend, assets, bundled json) live under sys._MEIPASS when frozen.
- Writable data (runs, uploads, avatars, logos, settings) must NOT live inside _MEIPASS
  (that is a temp dir), so frozen builds use %LOCALAPPDATA%\\CS2DemoAnalyzer.
"""
import os
import sys
from pathlib import Path

FROZEN = bool(getattr(sys, "frozen", False))

if FROZEN:
    RES = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    _base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    DATA = Path(_base) / "CS2DemoAnalyzer"
else:
    RES = Path(__file__).resolve().parents[1]
    DATA = RES / "data"

FRONTEND = RES / "frontend"
ASSETS = RES / "assets"
MAPS_PATH = ASSETS / "maps" / "maps.json"

RUNS = DATA / "runs"
UPLOADS = DATA / "uploads"
AVATARS = DATA / "avatars"
LOGOS = DATA / "logos"
SHOTS = DATA / "shots"
SETTINGS = DATA / "settings.json"
AVATAR_CACHE_PATH = DATA / "avatar_cache.json"

for _p in (DATA, RUNS, UPLOADS, AVATARS, LOGOS, SHOTS):
    _p.mkdir(parents=True, exist_ok=True)