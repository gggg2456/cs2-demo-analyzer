"""Prefetch online utility tutorial videos for every map into data/utility_videos.json.

Also downloads each video's cover screenshot into assets/utcovers/<bvid>.jpg so the
tutorial page works offline inside the packaged EXE.
"""
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "server") not in sys.path:
    sys.path.insert(0, str(ROOT / "server"))

import app


def local_cover(v):
    bvid = v.get("bvid") or ""
    pic = v.get("pic") or ""
    if not bvid or not pic:
        return False
    outdir = app.ASSETS / "utcovers"
    dest = outdir / f"{bvid}.jpg"
    if dest.exists() and dest.stat().st_size > 2000:
        v["pic"] = f"/assets/utcovers/{bvid}.jpg"
        return True
    try:
        outdir.mkdir(parents=True, exist_ok=True)
        r = app.requests.get(pic, headers={**app.UA, "Referer": "https://www.bilibili.com/"}, timeout=10)
        if r.ok and len(r.content) > 2000 and r.content[:2] in (b"\xff\xd8", b"\x89P"):
            dest.write_bytes(r.content)
            v["pic"] = f"/assets/utcovers/{bvid}.jpg"
            return True
    except Exception:
        pass
    return False


def main():
    maps = sorted(app.MAPS.keys())
    cache_path = app.paths.DATA / "utility_videos.json"
    cache = app._utility_videos_cache_read()
    ok = miss = covers = 0
    for m in maps:
        vids, kw = app._utility_videos_lookup(m)
        if vids:
            for v in vids:
                if local_cover(v):
                    covers += 1
            cache[m] = {"ts": int(time.time()), "videos": vids, "keyword": kw}
            ok += 1
            print(f"ok   {m:12s} {len(vids)} videos | kw={kw}")
        else:
            miss += 1
            print(f"MISS {m}")
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    print(f"done ok={ok} miss={miss} covers={covers} keys={len(cache)} file={cache_path}")


if __name__ == "__main__":
    main()
