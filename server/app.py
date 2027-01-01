"""CS2 Demo Analyzer - Flask entry point (local only, 127.0.0.1:8765)."""
import hashlib
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import threading
import time
import webbrowser
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

import requests
from flask import Flask, abort, jsonify, request, send_from_directory

# ------------------------------------------------------------------ logging
import logging
import sys
import traceback


def _log_path():
    base = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parents[1]
    return base / "app_debug.log"


LOG_FILE = _log_path()
logging.basicConfig(
    filename=str(LOG_FILE),
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(threadName)s] %(message)s",
    encoding="utf-8",
)
log = logging.getLogger("roundlab")
log.info("=" * 60)
log.info("boot: frozen=%s exe=%s cwd=%s", getattr(sys, "frozen", False), sys.executable, os.getcwd())


def parse_demo(*args, **kwargs):
    """Import awpy/polars lazily: keeps the window opening fast."""
    try:
        import parse_full as _pf
        return _pf.parse(*args, **kwargs)
    except Exception:
        log.exception("parse_demo failed")
        raise


import paths

ROOT = paths.RES
FRONTEND = paths.FRONTEND
DATA = paths.DATA
ASSETS = paths.ASSETS
RUNS = paths.RUNS
UPLOADS = paths.UPLOADS
AVATARS = paths.AVATARS
for d in (RUNS, UPLOADS, AVATARS):
    d.mkdir(parents=True, exist_ok=True)

MAPS_PATH = paths.MAPS_PATH
MAPS = json.loads(MAPS_PATH.read_text(encoding="utf-8")) if MAPS_PATH.exists() else {}

TEAMS_PATH = DATA / "pro_teams.json"
AVATAR_CACHE_PATH = paths.AVATAR_CACHE_PATH
LOGOS = paths.LOGOS
CACHE_LOCK = threading.Lock()

JOBS = {}
JOBS_LOCK = threading.Lock()
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CS2DemoAnalyzer/1.0"}

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 * 1024 * 1024


# ------------------------------------------------------------------ helpers
def job(run_id):
    with JOBS_LOCK:
        return JOBS.get(run_id)


def set_job(run_id, **kw):
    with JOBS_LOCK:
        cur = JOBS.setdefault(run_id, {})
        cur.update(kw)
        return cur


FRAME_SCHEMA_MIN = 2


def replay_path(run_id):
    return RUNS / run_id / "replay.json"


def cache_is_current(run_id):
    """Old runs (without per-frame armor/money/weapon) must be rebuilt, otherwise the
    HUD freezes at $0 with bogus weapons."""
    p = replay_path(run_id)
    if not p.exists():
        return False
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if int(raw.get("frameSchema") or 0) < FRAME_SCHEMA_MIN:
        return False
    if int(raw.get("meta", {}).get("scoreSchema") or 0) < 2:
        return False
    rounds = raw.get("rounds") or []
    return bool(rounds) and all(r.get("winTeam") and r.get("teamASide") for r in rounds)


def load_players_meta():
    p = DATA / "pro_players.json"
    if not p.exists():
        return {}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def load_teams():
    if not TEAMS_PATH.exists():
        return {}
    try:
        return json.loads(TEAMS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def load_avatar_cache():
    if not AVATAR_CACHE_PATH.exists():
        return {}
    try:
        data = json.loads(AVATAR_CACHE_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_avatar_cache(cache):
    with CACHE_LOCK:
        tmp = AVATAR_CACHE_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(AVATAR_CACHE_PATH)


def infer_teams(players):
    """Cross-reference demo nicknames with pro_players.team; majority per side, >=3 votes."""
    pro = load_players_meta()
    teams = load_teams()
    votes = {"T": {}, "CT": {}}
    for p in players or []:
        slug = (pro.get((p.get("name") or "").strip()) or {}).get("team")
        if slug in teams and p.get("side") in votes:
            votes[p["side"]][slug] = votes[p["side"]].get(slug, 0) + 1
    out = {}
    for side in ("T", "CT"):
        if not votes[side]:
            continue
        slug, n = max(votes[side].items(), key=lambda kv: kv[1])
        if n >= 3:
            t = teams[slug]
            out[side] = {"slug": slug, "name": t.get("name"), "color": t.get("color") or "#8b9ab0",
                         "logo": f"/api/logo/{slug}", "votes": n}
    if len(out) == 2 and out["T"]["slug"] == out["CT"]["slug"]:
        return {}
    return out


def start_parse(run_id, demo_path, mode, my_id):
    set_job(run_id, status="parsing", stage="排队中", progress=2, error=None)

    def work():
        def say(stage, pct):
            set_job(run_id, stage=stage, progress=pct)

        try:
            replay, summary = parse_demo(demo_path, RUNS / run_id, MAPS, mode, my_id, say)
            set_job(run_id, status="done", stage="完成", progress=100,
                    map=replay["map"], summary=summary, rounds=replay["meta"]["roundCount"])
        except Exception as exc:  # surfaced verbatim to the upload page
            log.exception("parse failed for %s", run_id)
            msg = str(exc).lower()
            if any(k in msg for k in ("demo", "parse", "source", "vpk", "magic",
                                      "unknownfile", "unknown", "invalid", "corrupt", "expected")):
                friendly = "文件解析失败，可能是 CSGO 旧版录像或文件损坏"
            else:
                friendly = f"解析失败：{exc}"[:180]
            set_job(run_id, status="error", stage="失败", error=friendly, progress=0)

    threading.Thread(target=work, daemon=True).start()


# ------------------------------------------------------------------ pages
def _html(name):
    """HTML must never be cached: a stale page keeps pointing at old script versions."""
    resp = send_from_directory(FRONTEND, name)
    resp.headers["Cache-Control"] = "no-store, must-revalidate"
    resp.headers["Pragma"] = "no-cache"
    return resp


@app.get("/")
def index():
    return _html("index.html")


@app.get("/replay")
def replay_page():
    return _html("replay.html")


@app.get("/static/<path:name>")
def static_files(name):
    resp = send_from_directory(FRONTEND, name)
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/assets/<path:name>")
def asset_files(name):
    return send_from_directory(ASSETS, name)


# ------------------------------------------------------------------ api
def _app_version():
    import sys
    for base in (paths.RES, Path(sys.executable).resolve().parent):
        try:
            return (base / "VERSION").read_text(encoding="utf-8").strip()
        except OSError:
            continue
    return "dev"


@app.get("/api/health")
def health():
    try:
        import awpy
        ver = getattr(awpy, "__version__", "?")
    except Exception:
        ver = "missing"
    return jsonify({"ok": True, "version": _app_version(), "awpy": f"awpy {ver}",
                    "engine": "awpy + polars", "maps": sorted(MAPS.keys())})



# ------------------------------------------------------------------ site teach videos
SITE_MAP_NAMES = {
    "de_dust2": "dust2", "de_mirage": "mirage", "de_inferno": "inferno",
    "de_nuke": "nuke", "de_ancient": "ancient", "de_anubis": "anubis",
    "de_overpass": "overpass", "de_train": "train", "de_vertigo": "vertigo",
}
SITE_VIDEO_TTL = 7 * 24 * 3600


def _site_video_cache_path():
    return paths.DATA / "site_videos.json"


def _site_video_cache_read():
    for cand in (_site_video_cache_path(), paths.RES / "data" / "site_videos.json"):
        try:
            return json.loads(cand.read_text(encoding="utf-8"))
        except Exception:
            continue
    return {}


def _site_video_cache_write(cache):
    try:
        paths.DATA.mkdir(parents=True, exist_ok=True)
        _site_video_cache_path().write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    except Exception:
        log.exception("site video cache write failed")


def _strip_tags(text):
    out = re.sub(r"<[^>]*>", "", str(text or ""))
    return out.replace("&quot;", '"').replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").strip()



def _dur_seconds(val):
    """Bilibili returns durations like '6:34' or '1:02:13'."""
    if isinstance(val, (int, float)):
        return int(val)
    parts = [x for x in re.split(r"[^0-9]", str(val or "0")) if x]
    if not parts:
        return 0
    try:
        nums = [int(x) for x in parts]
    except Exception:
        return 0
    sec = 0
    for n in nums:
        sec = sec * 60 + n
    return sec


def _bili_video_search(keyword, page=1):
    """Search Bilibili for videos; returns [] on any problem."""
    try:
        from urllib.parse import quote as _uq
        u = ("https://api.bilibili.com/x/web-interface/search/all?keyword="
             + _uq(keyword) + f"&page={page}")
        r = requests.get(u, headers=UA, timeout=8)
        if not r.ok:
            return []
        d = r.json()
        vids = ((d.get("data") or {}).get("result") or {}).get("video") or []
        out = []
        for v in vids:
            bvid = (v.get("bvid") if hasattr(v, "get") else "") or ""
            if not bvid:
                continue
            pic = str(v.get("pic") or v.get("cover") or "")
            if pic.startswith("//"):
                pic = "https:" + pic
            out.append({
                "bvid": bvid,
                "title": _strip_tags(v.get("title")),
                "author": str(v.get("author") or ""),
                "play": int(v.get("play") or 0),
                "duration": _dur_seconds(v.get("duration")),
                "pic": pic,
                "url": f"https://www.bilibili.com/video/{bvid}",
            })
        return out
    except Exception as exc:
        log.info("bili search failed (%s): %s", keyword, type(exc).__name__)
        return []


def _site_videos_lookup(map_name, site):
    short = SITE_MAP_NAMES.get(map_name) or map_name.replace("de_", "")
    sl = short.lower()
    site_l = site.lower()
    kws = [f"{short} {site}点 爆点教学", f"{short} {site}点 爆点", f"{short} {site}区 进点"]
    for kw in kws:
        raw = _bili_video_search(kw)
        if not raw:
            continue
        seen, items = set(), []
        for v in raw:
            t = v["title"].lower()
            if sl in t and v["bvid"] not in seen:
                seen.add(v["bvid"])
                items.append(v)
        if len(items) < 4:
            # map name missing in title: accept explicit site words like "A点 / B区 / A大"
            for v in raw:
                t = v["title"].lower()
                if v["bvid"] in seen:
                    continue
                if any(f"{site_l}{x}" in t for x in ("点", "区", "大", "门", "包")):
                    seen.add(v["bvid"])
                    items.append(v)
        if items:
            items.sort(key=lambda v: (-v["play"], -v["duration"]))
            return items[:6], kw
    return [], (kws[0] if kws else "")


def _search_url(kw):
    import urllib.parse as _up
    return "https://search.bilibili.com/all?keyword=" + _up.quote(kw or "")


@app.get("/api/site-videos")
def site_videos():
    map_name = (request.args.get("map") or "").strip().lower()
    site = (request.args.get("site") or "A").strip().upper()
    refresh = request.args.get("refresh") == "1"
    if site not in ("A", "B"):
        site = "A"
    key = f"{map_name}|{site}"
    cache = _site_video_cache_read()
    entry = cache.get(key) or {}
    ts = entry.get("ts") or 0
    fresh = bool(entry) and (time.time() - ts < SITE_VIDEO_TTL)
    no_internet = os.environ.get("ROUNDLAB_NO_NET") == "1"

    if entry and fresh and not refresh:
        ekw = entry.get("keyword") or f"{map_name} {site}点 爆点教学"
        return jsonify({"videos": entry.get("videos") or [], "keyword": ekw,
                        "cached": True, "fallback": False, "searchUrl": _search_url(ekw)})

    if no_internet:
        vids = entry.get("videos") or []
        kw = entry.get("keyword") or f"{map_name} {site}点 爆点教学"
        return jsonify({"videos": vids, "keyword": kw, "cached": bool(vids), "fallback": not vids,
                        "searchUrl": _search_url(kw), "offline": True})

    vids, kw = _site_videos_lookup(map_name, site)
    if vids:
        cache[key] = {"ts": int(time.time()), "videos": vids, "keyword": kw}
        _site_video_cache_write(cache)
        return jsonify({"videos": vids, "keyword": kw, "cached": False, "fallback": False,
                        "searchUrl": _search_url(kw)})
    # network failed or no hits -> cached fallback
    if entry.get("videos"):
        return jsonify({"videos": entry.get("videos"), "keyword": entry.get("keyword") or kw,
                        "cached": True, "fallback": True, "searchUrl": _search_url(kw)})
    return jsonify({"videos": [], "keyword": kw, "cached": False, "fallback": True,
                    "searchUrl": _search_url(kw)})



@app.get("/api/utility-teach")
def utility_teach():
    for cand in (paths.DATA / "utility_teach.json", paths.RES / "data" / "utility_teach.json"):
        try:
            return jsonify(json.loads(cand.read_text(encoding="utf-8")))
        except Exception:
            continue
    return jsonify({"maps": []})


def _steam_xml(steamid, timeout=4):
    try:
        r = requests.get(f"https://steamcommunity.com/id/{steamid}/?xml=1", headers=UA, timeout=timeout)
        if r.ok and len(r.content) > 80:
            return r.content
    except Exception:
        pass
    return None


@app.get("/api/steam-profile")
def steam_profile():
    sid = (request.args.get("steamid") or "").strip()
    if not re.fullmatch(r"\d{8,20}", sid):
        return jsonify({"ok": False, "error": "SteamID64 格式不对"}), 400
    data = _steam_xml(sid)
    if data:
        text = data.decode("utf-8", "ignore")
        mn = re.search(r"<nickname>([^<]+)</nickname>", text, re.I)
        nick = mn.group(1).strip() if mn else ""
        return jsonify({"ok": True, "offine": False, "steamid": sid, "nick": nick})
    return jsonify({"ok": False, "offine": True, "steamid": sid,
                    "reason": "无法连接 Steat 社区（离线或平台不可达）"})


@app.get("/api/steam-inventory")
def steam_inventory():
    sid = (request.args.get("steamid") or "").strip()
    if not re.fullmatch(r"\d{8,20}", sid):
        return jsonify({"ok": False, "error": "SteamID64 格式不对"}), 400
    items = []
    try:
        r = requests.get(f"https://steamcommunity.com/inventory/{sid}/730/2?xml=1", headers=UA, timeout=4)
        if r.ok and len(r.content) > 100:
            text = r.content.decode("utf-8", "ignore")
            try:
                d = json.loads(text)
            except Exception:
                d = None
            raw_items = (d.get("items") if d and hasattr(d, "get") else None) or []
            for it in raw_items[:300]:
                items.append({"name": it.get("market_hash_name") or it.get("name") or "?",
                              "price": float(it.get("price") or it.get("lowest_price") or 0)})
            if items:
                return jsonify({"ok": True, "offine": False, "steamid": sid, "items": items})
    except Exception:
        pass
    return jsonify({"ok": False, "offine": True, "steamid": sid, "items": [],
                    "reason": "无法连接 Steat 社区（离线或平台不可达），可先手动记录库存与价格"})



# ------------------------------------------------------------------ utility tutorial videos (online)
UTIL_MAP_ALIAS = {
    "de_dust2": ["dust2", "沙二", "炙热沙城", "沙城"],
    "de_mirage": ["mirage", "荒漠迷城", "米垃圾", "迷城"],
    "de_inferno": ["inferno", "炼狱", "小镇"],
    "de_nuke": ["nuke", "核子"],
    "de_ancient": ["ancient", "远古"],
    "de_anubis": ["anubis", "阿努比斯"],
}
UTIL_VIDEO_TTL = 7 * 24 * 3600


def _utility_videos_cache_read():
    for cand in (paths.DATA / "utility_videos.json", paths.RES / "data" / "utility_videos.json"):
        try:
            return json.loads(cand.read_text(encoding="utf-8"))
        except Exception:
            continue
    return {}


def _utility_videos_cache_write(cache):
    try:
        paths.DATA.mkdir(parents=True, exist_ok=True)
        (paths.DATA / "utility_videos.json").write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    except Exception:
        log.exception("utility videos cache write failed")


def _utility_videos_lookup(map_name):
    al = UTIL_MAP_ALIAS.get(map_name) or [(map_name or "").replace("de_", "")]
    kwd = al[0]
    kws = [f"{kwd} 道具教学", f"{kwd} 烟 闪 火 教学", f"{kwd} 道具"]
    for kw in kws:
        raw = _bili_video_search(kw)
        if not raw:
            continue
        seen, items = set(), []
        for v in raw:
            t = v["title"].lower()
            if any(a.lower() in t for a in al) and v["bvid"] not in seen:
                seen.add(v["bvid"])
                items.append(v)
        if len(items) >= 3:
            items.sort(key=lambda v: (-v["play"], -v["duration"]))
            return items[:8], kw
    # last resort: no map-name hits at all -> return the first keyword's top map-relevant results
    raw = _bili_video_search(kws[0])
    seen, items = set(), []
    for v in raw:
        if v["bvid"] not in seen:
            seen.add(v["bvid"])
            items.append(v)
    items.sort(key=lambda v: (-v["play"], -v["duration"]))
    return items[:6], kws[0]


@app.get("/api/utility-videos")
def utility_videos():
    map_name = (request.args.get("map") or "").strip().lower()
    refresh = request.args.get("refresh") == "1"
    cache = _utility_videos_cache_read()
    entry = cache.get(map_name) or {}
    fresh = bool(entry) and (time.time() - (entry.get("ts") or 0) < UTIL_VIDEO_TTL)
    no_internet = os.environ.get("ROUNDLAB_NO_NET") == "1"
    if entry and fresh and not refresh:
        ekw = entry.get("keyword") or ""
        return jsonify({"map": map_name, "videos": entry.get("videos") or [], "keyword": ekw,
                        "cached": True, "offline": False, "searchUrl": _search_url(ekw)})
    if no_internet:
        vids = entry.get("videos") or []
        kw = entry.get("keyword") or ""
        return jsonify({"map": map_name, "videos": vids, "keyword": kw,
                        "cached": bool(vids), "offline": True, "searchUrl": _search_url(kw)})
    vids, kw = _utility_videos_lookup(map_name)
    if vids:
        cache[map_name] = {"ts": int(time.time()), "videos": vids, "keyword": kw}
        _utility_videos_cache_write(cache)
        return jsonify({"map": map_name, "videos": vids, "keyword": kw,
                        "cached": False, "offline": False, "searchUrl": _search_url(kw)})
    if entry.get("videos"):
        return jsonify({"map": map_name, "videos": entry.get("videos"), "keyword": entry.get("keyword") or kw,
                        "cached": True, "offline": True, "searchUrl": _search_url(kw)})
    return jsonify({"map": map_name, "videos": [], "keyword": kw, "cached": False, "offline": True,
                    "searchUrl": _search_url(kw)})



# ------------------------------------------------------------------ music box (hottest online playlist)
MUSIC_BOX_TTL = 12 * 3600


def _music_box_cache_path():
    return paths.DATA / "music_box.json"


def _music_box_cache_read():
    for cand in (_music_box_cache_path(), paths.RES / "data" / "music_box.json"):
        try:
            d = json.loads(cand.read_text(encoding="utf-8"))
            return d.get("box") or d
        except Exception:
            continue
    return {}


def _music_box_cache_write(box):
    try:
        paths.DATA.mkdir(parents=True, exist_ok=True)
        _music_box_cache_path().write_text(json.dumps({"box": box}, ensure_ascii=False), encoding="utf-8")
    except Exception:
        log.exception("music box cache write failed")


def _music_song_url(song_id):
    try:
        from urllib.parse import quote as _uq
        u = ("https://music.163.com/api/song/enhance/player/url/v1?ids="
             + _uq("[" + str(song_id) + "]") + "&level=exhigh&encodeType=aac")
        r = requests.get(u, headers=UA, timeout=8)
        d = r.json()
        data = d.get("data") or []
        if data and data[0].get("url"):
            return data[0]["url"]
    except Exception:
        pass
    return ""


def _music_box_fetch():
    """Hottest online playlist (音乐盒): music.163.com toplist sorted by playCount."""
    r = requests.get("https://music.163.com/api/toplist", headers=UA, timeout=10)
    d = r.json()
    lists = [x for x in (d.get("list") or []) if x.get("id")]
    if not lists:
        return {}
    lists.sort(key=lambda x: -(x.get("playCount") or 0))
    top = lists[0]
    r2 = requests.get(f"https://music.163.com/api/v6/playlist/detail?id={top['id']}", headers=UA, timeout=10)
    pl = (r2.json() or {}).get("playlist") or {}
    tracks = []
    for t in (pl.get("tracks") or [])[:10]:
        tid = t.get("id")
        if not tid:
            continue
        url = _music_song_url(tid)
        if not url:
            continue
        art = " / ".join([a.get("name") for a in (t.get("ar") or []) if a.get("name")])
        tracks.append({
            "id": tid, "name": t.get("name") or "", "artist": art,
            "duration": int((t.get("dt") or 0) / 1000),
            "cover": (t.get("al") or {}).get("picUrl") or "",
            "url": url,
        })
    return {
        "name": top.get("name") or "", "id": top.get("id"),
        "playCount": top.get("playCount") or 0,
        "cover": top.get("coverImgUrl") or "",
        "tracks": tracks,
        "ts": int(time.time()),
    }


@app.get("/api/music-box")
def music_box():
    entry = _music_box_cache_read() or {}
    fresh = bool(entry.get("tracks")) and (time.time() - (entry.get("ts") or 0) < MUSIC_BOX_TTL)
    no_internet = os.environ.get("ROUNDLAB_NO_NET") == "1"
    if fresh and request.args.get("refresh") != "1":
        return jsonify({"ok": True, "cached": True, "offline": False, "box": entry})
    if no_internet:
        return jsonify({"ok": bool(entry.get("tracks")), "cached": bool(entry.get("tracks")),
                        "offline": True, "box": entry})
    try:
        box = _music_box_fetch()
        if box and box.get("tracks"):
            _music_box_cache_write(box)
            return jsonify({"ok": True, "cached": False, "offline": False, "box": box})
    except Exception:
        log.exception("music box fetch failed")
    if entry.get("tracks"):
        return jsonify({"ok": True, "cached": True, "offline": True, "box": entry})
    return jsonify({"ok": False, "cached": False, "offline": True, "box": entry})


@app.post("/api/upload")
def upload():
    f = request.files.get("file")
    if f is None or not f.filename:
        return jsonify({"error": "没有收到文件"}), 400
    if not f.filename.lower().endswith(".dem"):
        return jsonify({"error": "只接受 .dem 文件"}), 400
    mode = (request.form.get("mode") or "pro").strip()
    my_id = (request.form.get("my_id") or "").strip()

    tmp = UPLOADS / f".incoming-{int(time.time() * 1000)}.dem"
    try:
        f.save(tmp)
        if tmp.stat().st_size < 1024:
            tmp.unlink(missing_ok=True)
            return jsonify({"error": "文件太小或已损坏，请确认是完整的 .dem 录像"}), 400
        sha = hashlib.sha1(tmp.read_bytes()[: 8 * 1024 * 1024] + str(tmp.stat().st_size).encode()).hexdigest()[:16]
    except OSError as exc:
        log.exception("upload save failed")
        return jsonify({"error": f"文件写入失败：{exc}"}), 400
    target = UPLOADS / f"{sha}.dem"
    if target.exists():
        tmp.unlink(missing_ok=True)
    else:
        tmp.replace(target)

    run_id = sha
    if cache_is_current(run_id):
        raw = json.loads(replay_path(run_id).read_text(encoding="utf-8"))
        set_job(run_id, status="done", stage="已解析过（复用缓存）", progress=100,
                map=raw.get("map"), rounds=raw.get("meta", {}).get("roundCount"))
        return jsonify({"runId": run_id, "status": "done", "map": raw.get("map")})

    start_parse(run_id, target, mode, my_id)
    return jsonify({"runId": run_id, "status": "parsing"})


ALLOW_LOCAL = os.environ.get("ROUNDLAB_ALLOW_LOCAL") == "1"
@app.get("/api/job/<run_id>")
def job_state(run_id):
    j = job(run_id)
    if not j:
        if replay_path(run_id).exists():
            return jsonify({"status": "done", "progress": 100, "stage": "已有缓存"})
        return jsonify({"status": "unknown"}), 404
    return jsonify(j)


@app.get("/api/replay/<run_id>")
def replay_get(run_id):
    p = replay_path(run_id)
    if p.exists() and not cache_is_current(run_id):
        # old cache has no per-frame money/weapon: rebuild it from the stored demo
        src = UPLOADS / f"{run_id}.dem"
        if not src.exists():
            return jsonify({"error": "旧缓存且原始 demo 已删除，请重新上传"}), 409
        start_parse(run_id, src, "pro", "")
        return jsonify({"pending": True, "runId": run_id}), 202
    if not p.exists():
        return jsonify({"error": "还没有解析结果"}), 404
    raw = json.loads(p.read_text(encoding="utf-8"))
    pro = load_players_meta()
    for pl in raw.get("players", []):
        info = pro.get((pl.get("name") or "").strip())
        if info:
            pl["photo"] = info.get("photo")
            if info.get("team"):
                pl["team"] = info["team"]
        else:
            pl["photo"] = None

    inferred = infer_teams(raw.get("players", []))
    for side in ("T", "CT"):
        info = inferred.get(side)
        if not info:
            continue
        raw.setdefault("teams", {}).setdefault(side, {})
        raw["teams"][side].update({"name": info["name"], "slug": info["slug"],
                                   "color": info["color"], "logo": info["logo"],
                                   "inferred": True})
    raw["teamInference"] = {s: {"slug": i["slug"], "votes": i["votes"]} for s, i in inferred.items()}
    threading.Thread(target=_warm_avatars,
                     args=([p.get("steamid") for p in raw.get("players", []) if p.get("steamid")],),
                     daemon=True).start()
    return jsonify(raw)


def _warm_avatars(steamids):
    """Best effort: pull avatars into data/avatars so the page never waits on the network."""
    cache = load_avatar_cache()
    for sid in steamids:
        target = AVATARS / f"{sid}.jpg"
        if target.exists() and target.stat().st_size > 800:
            continue
        url = (cache.get(sid) or {}).get("url")
        if not url:
            url = _steam_avatar_url(sid)
            if url:
                cache[sid] = {"url": url, "fetched_at": int(time.time())}
                save_avatar_cache(cache)
        if not url:
            continue
        img = _download_image(url)
        if img:
            target.write_bytes(img)
            print(f"[avatar] warmed {sid}", flush=True)


@app.get("/api/replay/<run_id>/round/<int:num>")
def replay_round(run_id, num):
    p = RUNS / run_id / f"round-{num}.json"
    if not p.exists():
        return jsonify({"error": "没有这个回合"}), 404
    return jsonify(json.loads(p.read_text(encoding="utf-8")))


def _steam_avatar_url(steamid):
    """Public profile XML -> avatarFull (no API key needed)."""
    try:
        r = requests.get(f"https://steamcommunity.com/profiles/{steamid}/?xml=1",
                         headers={**UA, "Referer": "https://steamcommunity.com/",
                                  "Accept": "text/xml,*/*;q=0.8"},
                         timeout=6)
        text = r.text or ""
        for tag in ("avatarFull", "avatarMedium"):
            m = re.search(rf"<{tag}><!\[CDATA\[(.*?)\]\]></{tag}>", text)
            if m and m.group(1).startswith("http"):
                return m.group(1)
    except Exception as exc:
        print(f"[avatar] steam xml failed for {steamid}: {type(exc).__name__}", flush=True)
    return None


def _download_image(url, referer="https://steamcommunity.com/"):
    try:
        r = requests.get(url, headers={**UA, "Referer": referer}, timeout=8)
        if r.ok and len(r.content) > 800 and r.content[:2] in (b"\xff\xd8", b"\x89P"):
            return r.content
    except Exception as exc:
        print(f"[avatar] image failed: {type(exc).__name__}", flush=True)
    return None


@app.get("/api/logo/<slug>")
def logo(slug):
    teams = load_teams()
    if slug not in teams:
        abort(404)
    for ext in ("png", "jpg", "jpeg", "webp", "svg"):
        p = LOGOS / f"{slug}.{ext}"
        if p.exists() and p.stat().st_size > 200:
            mime = {"svg": "image/svg+xml", "png": "image/png", "webp": "image/webp"}.get(ext, "image/jpeg")
            return send_from_directory(LOGOS, p.name, mimetype=mime)
    remote = (teams[slug] or {}).get("remote")
    if remote:
        try:
            r = requests.get(remote, headers={**UA, "Referer": "https://www.hltv.org/"}, timeout=4)
            if r.ok and len(r.content) > 500:
                ext = "svg" if r.content[:5].startswith(b"<svg") or b"<svg" in r.content[:200] else (
                    "png" if r.content[:4] == b"\x89PNG" else "jpg")
                (LOGOS / f"{slug}.{ext}").write_bytes(r.content)
                mime = {"svg": "image/svg+xml", "png": "image/png"}.get(ext, "image/jpeg")
                return send_from_directory(LOGOS, f"{slug}.{ext}", mimetype=mime)
        except Exception as exc:
            print(f"[logo] remote failed for {slug}: {type(exc).__name__}", flush=True)
    local = ASSETS / "teams" / f"{slug}.svg"
    if local.exists():
        return send_from_directory(local.parent, local.name, mimetype="image/svg+xml")
    abort(404)


@app.get("/api/avatar/<steamid>")
def avatar(steamid):
    if not re.fullmatch(r"\d{10,20}", steamid or ""):
        abort(404)
    refresh = request.args.get("refresh") == "1"
    cached_file = AVATARS / f"{steamid}.jpg"
    if cached_file.exists() and cached_file.stat().st_size > 800 and not refresh:
        return send_from_directory(AVATARS, cached_file.name, mimetype="image/jpeg")

    cache = load_avatar_cache()
    entry = cache.get(steamid) if not refresh else None
    url = (entry or {}).get("url")

    if not url:
        url = _steam_avatar_url(steamid)
        if url:
            cache[steamid] = {"url": url, "fetched_at": int(time.time())}
            save_avatar_cache(cache)
            print(f"[avatar] cached url for {steamid}", flush=True)

    if not url:
        abort(404)

    img = _download_image(url)
    if img:
        cached_file.write_bytes(img)
        return send_from_directory(AVATARS, cached_file.name, mimetype="image/jpeg")
    # last resort: serve through the CDN URL directly would leak to the browser; report 404
    abort(404)


SYSTEM_PROMPTS = {
    "coach": ("你是 CS2 顶级教练。用不超过 50 字的专业术语点评当前局势，"
              "给一条可执行建议（站位/道具/节奏），不要编造数据里没有的信息。"),
    "roast": ("你是阴阳怪气的中文 CS2 解说。用不超过 50 字嘲讽当前失误的选手或队伍，"
              "要求有趣、犀利但只针对操作，禁止人身攻击、家人、国籍、疾病等，不要编造数据。"),
}


@app.post("/api/polish")
def polish():
    body = request.get_json(force=True, silent=True) or {}
    key = (body.get("key") or "").strip()
    base = (body.get("baseUrl") or "").strip().rstrip("/")
    model = (body.get("model") or "").strip()
    tone = body.get("tone") if body.get("tone") in SYSTEM_PROMPTS else "coach"
    items = body.get("items") or body.get("findings") or []
    if not (key and base and model and items):
        return jsonify({"ok": False, "error": "缺少 key / baseUrl / model / items"}), 400
    ctx = body.get("context") or {}
    hint = ""
    if ctx:
        hint = ("\n\n当前局势数据：" + json.dumps({
            "round": ctx.get("round"), "sec": ctx.get("sec"), "alive": ctx.get("alive"),
        }, ensure_ascii=False))
    bullets = "\n".join(
        f"{i + 1}. {it.get('title', '')}：{it.get('body', '')}".rstrip("：")
        for i, it in enumerate(items))
    payload = {
        "model": model,
        "temperature": 0.6 if tone == "roast" else 0.35,
        "max_tokens": 500,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPTS[tone]},
            {"role": "user", "content": bullets + hint + "\n\n只输出编号列表，每条一行，不用加引号。"},
        ],
    }
    try:
        r = requests.post(f"{base}/chat/completions",
                          headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                          json=payload, timeout=8)
        if not r.ok:
            return jsonify({"ok": False, "error": f"LLM HTTP {r.status_code}"})
        content = (r.json().get("choices") or [{}])[0].get("message", {}).get("content", "")
        lines = [re.sub(r"^\s*\d+[.、)]\s*", "", ln).strip() for ln in content.splitlines()]
        lines = [ln for ln in lines if ln]
        if not lines:
            return jsonify({"ok": False, "error": "LLM 返回空内容"})
        if len(lines) < len(items):
            lines += [str(it.get("body", "")) for it in items[len(lines):]]
        texts = [ln[:80] for ln in lines[: len(items)]]
        return jsonify({"ok": True, "tone": tone, "texts": texts})
    except requests.Timeout:
        return jsonify({"ok": False, "error": "LLM 超时（8s）"})
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)[:200]})


@app.get("/api/settings")
def settings_get():
    p = DATA / "settings.json"
    cfg = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
    return jsonify({"model": cfg.get("model", ""), "baseUrl": cfg.get("baseUrl", "")})


@app.post("/api/settings")
def settings_post():
    body = request.get_json(force=True, silent=True) or {}
    cfg = {"model": (body.get("model") or "").strip(),
           "baseUrl": (body.get("baseUrl") or "").strip()}
    (DATA / "settings.json").write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    return jsonify({"ok": True})


def _open_browser():
    if os.environ.get("CS2_NO_BROWSER") == "1":
        return
    time.sleep(1.2)
    try:
        webbrowser.open("http://127.0.0.1:8765/")
    except Exception:
        pass


@app.errorhandler(Exception)
def _log_unhandled(exc):
    from werkzeug.exceptions import HTTPException
    if isinstance(exc, HTTPException):
        return exc                      # keep 404/405/etc. intact
    log.exception("unhandled error: %s %s", request.method, request.path)
    return jsonify({"error": type(exc).__name__}), 500


if __name__ == "__main__":
    threading.Thread(target=_open_browser, daemon=True).start()
    print("CS2 Demo Analyzer -> http://127.0.0.1:8765", flush=True)
    try:
        log.info("flask starting on 127.0.0.1:8765")
        app.run(host="127.0.0.1", port=8765, threaded=True, use_reloader=False,
                debug=False, use_debugger=False)
    except Exception:
        log.exception("flask failed to start")
        raise