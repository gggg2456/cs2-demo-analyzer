"""Prefetch site teaching videos for every map × site into data/site_videos.json."""
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "server") not in sys.path:
    sys.path.insert(0, str(ROOT / "server"))

import app


def main():
    maps = sorted(app.MAPS.keys())
    cache_path = app._site_video_cache_path()
    cache = app._site_video_cache_read()
    ok = miss = 0
    for m in maps:
        for site in ("A", "B"):
            key = f"{m}|{site}"
            vids, kw = app._site_videos_lookup(m, site)
            if vids:
                cache[key] = {"ts": int(time.time()), "videos": vids, "keyword": kw}
                ok += 1
                print(f"ok   {key:14s} {len(vids)} videos")
            else:
                miss += 1
                print(f"MISS {key}")
    cache_path.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    print(f"done ok={ok} miss={miss} file={cache_path} keys={len(cache)}")


if __name__ == "__main__":
    main()
