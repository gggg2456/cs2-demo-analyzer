"""Build 道具教学专区 assets from locally parsed demos.

Outputs:
  assets/lineups/<map>_nades.png    扔点图: radar + T-side smoke/fire/flash detonation clusters
  assets/lineups/<map>_compare.png  对比图: T side vs CT side detonation spots
  data/utility_teach.json           index consumed by /api/utility-teach
"""
import json
import math
import os
from PIL import Image, ImageDraw

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNS = ROOT / "data" / "runs"
MAPS = ROOT / "assets" / "maps"
OUT = ROOT / "assets" / "lineups"
INDEX = ROOT / "data" / "utility_teach.json"

T_COLOR = (244, 184, 40)
CT_COLOR = (61, 139, 255)
FIRE_COLOR = (255, 110, 30)


def hex_of(map_name):
    return (map_name or "").replace("de_", "").upper()


def cluster(points, radius=110):
    groups = []
    for px in points:
        hit = None
        for g in groups:
            if math.hypot(g["x"] - px[0], g["y"] - px[1]) <= radius:
                hit = g
                break
        if hit:
            hit["n"] += 1
            hit["x"] = (hit["x"] * (hit["n"] - 1) + px[0]) / hit["n"]
            hit["y"] = (hit["y"] * (hit["n"] - 1) + px[1]) / hit["n"]
        else:
            groups.append({"x": px[0], "y": px[1], "n": 1})
    groups.sort(key=lambda g: -g["n"])
    return groups


def gather():
    sigs = set()
    per_map = {}
    for name in os.listdir(RUNS):
        if name.startswith("chk_"):
            continue
        if name.startswith("_") and name not in ("_dyn", "_user"):
            continue
        p = RUNS / name / "replay.json"
        if not p.exists():
            continue
        try:
            r = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        m = r.get("map")
        if not m or not (MAPS / f"{m}_radar.png").exists():
            continue
        gs = r.get("grenades") or []
        sig = (m, r.get("meta", {}).get("roundCount"), len(gs))
        if sig in sigs:
            continue
        sigs.add(sig)
        lm = (r.get("radar") or {}).get("landmarks") or {}
        rec = per_map.setdefault(m, {"rounds": 0, "runs": 0, "items": []})
        rec["rounds"] += r.get("meta", {}).get("roundCount") or 0
        rec["runs"] += 1
        for g in gs:
            px = g.get("px")
            if not px or len(px) < 2:
                continue
            site = ""
            best = 1e9
            for k, v in (lm or {}).items():
                d = math.hypot(px[0] - v[0], px[1] - v[1])
                if d < best:
                    best = d
                    site = "A" if k == "bombA" else "B"
            if best > 420:
                site = ""
            rec["items"].append({
                "side": g.get("side") or "", "type": g.get("type") or "",
                "x": px[0], "y": px[1], "site": site,
            })
    return per_map


def nades_image(map_name, rec, meta):
    src = Image.open(MAPS / f"{map_name}_radar.png").convert("RGBA")
    out = src.copy()
    layer = Image.new("RGBA", src.size, (0, 0, 0, 0))
    dr = ImageDraw.Draw(layer)
    scale = float(meta.get("scale") or 5.0)
    r_smoke = max(26, 144 / scale)
    r_fire = max(26, 150 / scale)
    t_items = [x for x in rec["items"] if x["side"] == "T"]
    smokes = cluster([(x["x"], x["y"]) for x in t_items if x["type"] == "smoke"])
    fires = cluster([(x["x"], x["y"]) for x in t_items if x["type"] == "fire"])
    flashes = [(x["x"], x["y"]) for x in t_items if x["type"] == "flash"]
    for c in smokes:
        dr.ellipse([c["x"] - r_smoke, c["y"] - r_smoke, c["x"] + r_smoke, c["y"] + r_smoke],
                   fill=(244, 184, 40, 60), outline=(255, 224, 102, 230), width=3)
        dr.ellipse([c["x"] - 5, c["y"] - 5, c["x"] + 5, c["y"] + 5], fill=(255, 255, 255, 240))
        if c["n"] > 1:
            dr.text((c["x"] - 8, c["y"] - 22), "x%d" % c["n"], fill=(255, 255, 255, 255))
    for c in fires:
        dr.ellipse([c["x"] - r_fire, c["y"] - r_fire, c["x"] + r_fire, c["y"] + r_fire],
                   fill=(255, 110, 30, 70), outline=(255, 170, 40, 235), width=3)
    for fx, fy in flashes:
        dr.ellipse([fx - 8, fy - 8, fx + 8, fy + 8], fill=(255, 230, 120, 230))
    out.alpha_composite(layer, (0, 0))
    dr2 = ImageDraw.Draw(out)
    dr2.rectangle([0, 0, 1024, 44], fill=(7, 11, 17, 210))
    dr2.text((14, 12), "%s  T-side nades  smoke x%d  fire x%d  flash x%d" % (
        hex_of(map_name), len([x for x in t_items if x["type"] == "smoke"]),
        len([x for x in t_items if x["type"] == "fire"]),
        len([x for x in t_items if x["type"] == "flash"])), fill=(234, 242, 255, 255))
    out.convert("RGB").save(OUT / f"{map_name}_nades.png")


def one_panel(map_name, rec, side, size, scale):
    base = Image.open(MAPS / f"{map_name}_radar.png").convert("RGBA").resize((size, size))
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    dr = ImageDraw.Draw(layer)
    f = size / 1024.0
    r_smoke = max(8, (144 / scale) * f)
    r_fire = max(8, (150 / scale) * f)
    items = [x for x in rec["items"] if x["side"] == side]
    col = T_COLOR if side == "T" else CT_COLOR
    for c in cluster([(x["x"], x["y"]) for x in items if x["type"] == "smoke"]):
        dr.ellipse([c["x"] * f - r_smoke, c["y"] * f - r_smoke,
                    c["x"] * f + r_smoke, c["y"] * f + r_smoke],
                   fill=(col[0], col[1], col[2], 80), outline=(col[0], col[1], col[2], 235), width=2)
    for c in cluster([(x["x"], x["y"]) for x in items if x["type"] == "fire"]):
        dr.ellipse([c["x"] * f - r_fire, c["y"] * f - r_fire,
                    c["x"] * f + r_fire, c["y"] * f + r_fire],
                   fill=(255, 110, 30, 60), outline=(255, 170, 40, 220), width=2)
    for x in items:
        if x["type"] == "flash":
            dr.ellipse([x["x"] * f - 4, x["y"] * f - 4, x["x"] * f + 4, x["y"] * f + 4],
                       fill=(255, 230, 120, 230))
    base.alpha_composite(layer, (0, 0))
    return base


def compare_image(map_name, rec, meta):
    size = 620
    pad = 40
    W = pad * 2 + size * 2 + 30
    H = 90 + size + 46
    canvas = Image.new("RGBA", (W, H), (7, 11, 17, 255))
    scale = float(meta.get("scale") or 5.0)
    left = one_panel(map_name, rec, "T", size, scale)
    right = one_panel(map_name, rec, "CT", size, scale)
    canvas.alpha_composite(left, (pad, 74))
    canvas.alpha_composite(right, (pad + size + 30, 74))
    dr = ImageDraw.Draw(canvas)
    dr.text((pad, 26), "%s  T SIDE" % hex_of(map_name), fill=(244, 184, 40, 255))
    dr.text((pad + size + 30, 26), "CT SIDE", fill=(61, 139, 255, 255))
    dr.text((pad, H - 30), "circle = smoke/fire spread   dots = flash", fill=(150, 165, 185, 255))
    canvas.convert("RGB").save(OUT / f"{map_name}_compare.png")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    maps_meta = json.loads((MAPS / "maps.json").read_text(encoding="utf-8"))
    per_map = gather()
    entries = []
    for map_name in sorted(per_map):
        rec = per_map[map_name]
        meta = maps_meta.get(map_name) or {}
        counts = {"smoke": 0, "fire": 0, "flash": 0, "he": 0}
        sides = {"T": {"smoke": 0, "fire": 0, "flash": 0, "he": 0},
                 "CT": {"smoke": 0, "fire": 0, "flash": 0, "he": 0}}
        sites = {"A": {"smoke": 0, "fire": 0, "flash": 0, "he": 0},
                 "B": {"smoke": 0, "fire": 0, "flash": 0, "he": 0}}
        for x in rec["items"]:
            t = x["type"]
            if t in counts:
                counts[t] += 1
            if x["side"] in sides and t in sides[x["side"]]:
                sides[x["side"]][t] += 1
            if x["site"] in sites and t in sites[x["site"]]:
                sites[x["site"]][t] += 1
        nades_image(map_name, rec, meta)
        compare_image(map_name, rec, meta)
        t_items = [x for x in rec["items"] if x["side"] == "T"]
        smokes = cluster([(x["x"], x["y"]) for x in t_items if x["type"] == "smoke"])[:8]
        # 3D 爆点图 spots: every side x type cluster
        spots = []
        radius_by_type = {"smoke": 110, "fire": 90, "flash": 60}
        for side in ("T", "CT"):
            for t in ("smoke", "fire", "flash"):
                pts = [(x["x"], x["y"]) for x in rec["items"]
                       if x["side"] == side and x["type"] == t]
                for c in cluster(pts, radius_by_type[t])[:14]:
                    spots.append({"t": t, "side": side,
                                  "x": round(c["x"], 1), "y": round(c["y"], 1), "n": c["n"]})
        entries.append({
            "map": map_name, "name": hex_of(map_name), "rounds": rec["rounds"], "runs": rec["runs"],
            "counts": counts, "sides": sides, "sites": sites,
            "smokeSpots": [{"x": round(c["x"], 1), "y": round(c["y"], 1), "n": c["n"]} for c in smokes],
            "spots": spots,
            "scale": float(meta.get("scale") or 5.0),
            "landmarks": meta.get("landmarks") or {},
            "radarImage": f"/assets/maps/{map_name}_radar.png",
            "nadesImage": f"/assets/lineups/{map_name}_nades.png",
            "compareImage": f"/assets/lineups/{map_name}_compare.png",
        })
        print("done", map_name, counts)
    INDEX.write_text(json.dumps({"maps": entries}, ensure_ascii=False), encoding="utf-8")
    print("maps", len(entries), "->", INDEX)


if __name__ == "__main__":
    main()
