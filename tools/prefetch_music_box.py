"""Prefetch the hottest online music-box playlist into data/music_box.json."""
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "server") not in sys.path:
    sys.path.insert(0, str(ROOT / "server"))

import app


def main():
    box = app._music_box_fetch()
    out = app.paths.DATA / "music_box.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"box": box}, ensure_ascii=False), encoding="utf-8")
    tr = box.get("tracks") or []
    print("box:", box.get("name"), "| playCount:", box.get("playCount"), "| tracks:", len(tr))
    for t in tr[:3]:
        print("  -", t.get("name"), "|", t.get("artist"), "|", t.get("duration"), "s |", str(t.get("url"))[:60])
    print("file:", out, "keys", len(tr))


if __name__ == "__main__":
    main()
