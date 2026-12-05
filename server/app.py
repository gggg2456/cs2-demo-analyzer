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
            set_job(run_id, status="error", stage="失败", error=str(exc), progress=0)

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
@app.get("/api/health")
def health():
    try:
        import awpy
        ver = getattr(awpy, "__version__", "?")
    except Exception:
        ver = "missing"
    return jsonify({"ok": True, "awpy": f"awpy {ver}", "engine": "awpy + polars",
                    "maps": sorted(MAPS.keys())})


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
    f.save(tmp)
    sha = hashlib.sha1(tmp.read_bytes()[: 8 * 1024 * 1024] + str(tmp.stat().st_size).encode()).hexdigest()[:16]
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
BLOCKED_HOSTS = ("5eplay", "wanmei", "perfectworld", "pwesports", "5e.cn")
MAX_DOWNLOAD = 2 * 1024 ** 3
DEMO_MAGIC = b"PBDEMS2"
UA_DL = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) CS2DemoAnalyzer/1.0"}


def _host_public(host):
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return False, "域名解析失败"
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved:
            if ALLOW_LOCAL:
                return True, ""
            return False, "内网地址被拒绝（需要 ROUNDLAB_ALLOW_LOCAL=1 才允许）"
    return True, ""


def _download(url, dest, limit=MAX_DOWNLOAD, timeout=(15, 300)):
    from urllib.parse import urlsplit as _split
    host = _split(url).hostname or ""
    ok, why = _host_public(host)
    if not ok:
        raise ValueError(why)
    total = 0
    hasher = hashlib.sha1()
    with requests.get(url, headers=UA_DL, stream=True, timeout=timeout, allow_redirects=True) as r:
        r.raise_for_status()
        ctype = (r.headers.get("Content-Type") or "").lower()
        if "text/html" in ctype:
            raise ValueError("这个地址返回的是网页而不是文件（可能需要登录）")
        tmp = dest.with_suffix(dest.suffix + ".part")
        with tmp.open("wb") as fh:
            for chunk in r.iter_content(1024 * 256):
                if not chunk:
                    continue
                total += len(chunk)
                if total > limit:
                    tmp.unlink(missing_ok=True)
                    raise ValueError("文件超过 2 GB 上限")
                hasher.update(chunk)
                fh.write(chunk)
        tmp.replace(dest)
    return dest, hasher.hexdigest()[:16], total


def _extract_zip_demo(archive: Path, outdir: Path):
    """Largest .dem member, path-traversal safe, 4 GB uncompressed cap."""
    best = None
    with zipfile.ZipFile(archive) as zf:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if not name.lower().endswith(".dem") or ".." in name.split("/"):
                continue
            if best is None or info.file_size > best.file_size:
                best = info
        if best is None:
            raise ValueError("压缩包里没有 .dem 文件")
        if best.file_size > 4 * 1024 ** 3:
            raise ValueError("压缩包里的 demo 超过 4 GB")
        target = outdir / "unzipped.dem"
        with zf.open(best) as src, target.open("wb") as dst:
            shutil.copyfileobj(src, dst, 1024 * 1024)
    return target


def _hltv_candidates(html):
    """Pull /download/demo/<id> and direct .dem/.zip links out of an HTML page."""
    cands = []
    for m in re.finditer(r"/download/demo/(\d+)", html or ""):
        cands.append(f"https://www.hltv.org/download/demo/{m.group(1)}")
    for m in re.finditer(r"https?://[^\s\"'<>]+?\.(?:dem|zip)(?:\?[^\s\"'<>]*)?", html or "", re.I):
        u = m.group(0)
        if u not in cands:
            cands.append(u)
    return list(dict.fromkeys(cands))


def _prepare_and_parse(run_id, url, mode, my_id):
    def say(stage, pct, **kw):
        set_job(run_id, stage=stage, progress=pct, **kw)

    try:
        say("解析链接", 6)
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        if any(k in host for k in BLOCKED_HOSTS):
            raise ValueError("该平台有登录防盗链限制，请前往网页点击下载后，手动拖入 .dem")
        if parts.scheme not in ("http", "https"):
            raise ValueError("只接受 http/https 链接")

        candidates = [url]
        if host.endswith("hltv.org") or parts.path in ("", "/"):
            say("读取页面", 12)
            try:
                page = requests.get(url, headers=UA_DL, timeout=20)
                html = page.text or ""
            except Exception as exc:
                raise ValueError(f"页面读取失败：{type(exc).__name__}")
            found = _hltv_candidates(html)
            if not found:
                raise ValueError("页面里没有找到公开的 demo 下载链接（可能需要登录或该比赛不提供 demo）")
            candidates = found

        last_error = None
        for cand in candidates[:3]:
            try:
                if cand.lower().endswith(".rar"):
                    raise ValueError("服务器没有 RAR 解压器：请在本机解压出 .dem 后拖入，或改用 .zip / .dem 直链")
                say("下载中", 26)
                suffix = ".zip" if cand.lower().endswith(".zip") else ".dem"
                raw = UPLOADS / f"dl-{run_id}{suffix}"
                _, sha, size = _download(cand, raw)
                say(f"下载完成（{size / 1048576:.0f} MB）", 46)

                if suffix == ".zip":
                    say("解压中", 52)
                    demo_path = _extract_zip_demo(raw, UPLOADS)
                    raw.unlink(missing_ok=True)
                else:
                    demo_path = raw
                with demo_path.open("rb") as fh:
                    if fh.read(7) != DEMO_MAGIC:
                        demo_path.unlink(missing_ok=True)
                        raise ValueError("下载到的文件不是 CS2 demo（文件头不匹配）")
                final = UPLOADS / f"{sha}.dem"
                if demo_path != final:
                    demo_path.replace(final)

                say("开始解析", 58)
                replay, summary = parse_demo(final, RUNS / run_id, MAPS, mode, my_id,
                                                   lambda stage, pct: say(stage, 55 + int(pct * 0.45)))
                set_job(run_id, status="done", stage="完成", progress=100,
                        map=replay["map"], summary=summary, rounds=replay["meta"]["roundCount"])
                return
            except ValueError as exc:
                last_error = exc
                continue
            except Exception as exc:
                last_error = ValueError(f"下载或解压失败：{type(exc).__name__}: {exc}")
                continue
        raise last_error or ValueError("链接里没有可用的 demo")
    except Exception as exc:
        set_job(run_id, status="error", stage="失败", error=str(exc), progress=0)


@app.post("/api/upload-url")
def upload_url():
    body = request.get_json(force=True, silent=True) or {}
    url = (body.get("url") or "").strip()
    mode = (body.get("mode") or "pro").strip()
    my_id = (body.get("my_id") or "").strip()
    if not url:
        return jsonify({"error": "缺少链接"}), 400
    if url.lower().startswith("steam://"):
        return jsonify({"error": "steam:// 链接应由页面本地处理，不需要发给服务器"}), 400
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return jsonify({"error": "只接受 http(s):// 的链接"}), 400
    host = parts.hostname.lower()
    if any(k in host for k in BLOCKED_HOSTS):
        return jsonify({"error": "该平台有登录防盗链限制，请前往网页点击下载后，手动拖入 .dem 文件"}), 400

    run_id = hashlib.sha1(f"{url}|{time.time()}".encode()).hexdigest()[:16]
    set_job(run_id, status="parsing", stage="排队中", progress=2, source="url")
    threading.Thread(target=_prepare_and_parse, args=(run_id, url, mode, my_id), daemon=True).start()
    return jsonify({"runId": run_id, "status": "parsing", "source": "url"}), 202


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