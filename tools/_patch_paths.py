"""Point server/app.py at server/paths.py so the same code works frozen and from source."""
from pathlib import Path

p = Path(__file__).resolve().parents[1] / "server" / "app.py"
s = p.read_text(encoding="utf-8")

OLD_CONST = '''ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
DATA = ROOT / "data"
ASSETS = ROOT / "assets"
RUNS = DATA / "runs"
UPLOADS = DATA / "uploads"
AVATARS = DATA / "avatars"'''

NEW_CONST = '''import paths

ROOT = paths.RES
FRONTEND = paths.FRONTEND
DATA = paths.DATA
ASSETS = paths.ASSETS
RUNS = paths.RUNS
UPLOADS = paths.UPLOADS
AVATARS = paths.AVATARS'''

assert OLD_CONST in s, "constants block not found"
s = s.replace(OLD_CONST, NEW_CONST)

s = s.replace('MAPS_PATH = ASSETS / "maps" / "maps.json"', "MAPS_PATH = paths.MAPS_PATH")
s = s.replace('AVATAR_CACHE_PATH = DATA / "avatar_cache.json"', "AVATAR_CACHE_PATH = paths.AVATAR_CACHE_PATH")
s = s.replace('LOGOS = DATA / "logos"\nLOGOS.mkdir(parents=True, exist_ok=True)', "LOGOS = paths.LOGOS")

p.write_text(s, encoding="utf-8")
print("patched:", "import paths" in s, "| maps:", "paths.MAPS_PATH" in s, "| logos:", "paths.LOGOS" in s)