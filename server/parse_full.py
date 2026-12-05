"""Parse one CS2 demo with Awpy into the compact replay.json the HUD reads.

Awpy 2.0.1 API notes (what this pinned version actually exposes):
  Demo(path).parse_header()
  Demo(path).parse_events(names, player_props, other_props) -> {name: DataFrame}
  Demo(path).parse_ticks(player_props, other_props)          -> DataFrame (all ticks)
There is no Demo.snapshots / demo.rounds / demo.stats / demo.round_economy in 2.0.1,
so rounds, economy and per-player stats are aggregated here from events + ticks.
"""
import json
import re
from collections import Counter
import math
import time
from pathlib import Path

import polars as pl
from awpy import Demo

SIDE = {2: "T", 3: "CT"}
SAMPLE_HZ = 1          # replay.json trajectory
DETAIL_HZ = 2          # per-round detail (path playback)

WEAPON_PRICES = {
    "AK-47": 2700, "M4A1-S": 2900, "M4A1": 3100, "AWP": 4750, "SSG 08": 1700,
    "SG 553": 3000, "AUG": 3300, "Galil AR": 1800, "FAMAS": 2050, "G3SG1": 5000, "SCAR-20": 5000,
    "MP9": 1250, "MAC-10": 1050, "MP7": 1500, "MP5-SD": 1500, "UMP-45": 1200, "P90": 2350, "PP-Bizon": 1400,
    "Nova": 1050, "Sawed-Off": 1100, "MAG-7": 1300, "XM1014": 2000, "M249": 5200, "Negev": 1700,
    "Glock-18": 200, "USP-S": 200, "P2000": 200, "Dual Berettas": 300, "P250": 300, "Five-SeveN": 500,
    "Tec-9": 500, "Desert Eagle": 700, "R8 Revolver": 600, "CZ75-Auto": 500,
    "Smoke Grenade": 300, "Flashbang": 200, "High Explosive Grenade": 300,
    "Molotov": 400, "Incendiary Grenade": 600, "Decoy Grenade": 50,
    "Kevlar Vest": 650, "Kevlar + Helmet": 1000, "Zeus x27": 200,
}
GRENADE_KIND = {
    "smokegrenade_detonate": "smoke",
    "flashbang_detonate": "flash",
    "hegrenade_detonate": "he",
    "inferno_startburn": "fire",
}


def _num(v, default=None):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return f if math.isfinite(f) else default


def compute_team_scores(rounds, round_sides):
    """Attribute every round win to a TEAM (sides swap at halftime), not to a side.

    round_sides[i] maps steamid -> "T"/"CT" at the start of round i.
    Returns (side_score, draws, team_wins, side_team) where side_score is keyed by the
    side each team holds at the END of the match, so the HUD labels stay truthful.
    """
    if not rounds or not round_sides:
        return {"T": 0, "CT": 0}, 0, {"A": 0, "B": 0}, {"T": "A", "CT": "B"}, [], []
    first = round_sides[0] or {}
    team_a = {sid for sid, side in first.items() if side == "T"}
    team_b = {sid for sid, side in first.items() if side == "CT"}
    wins = {"A": 0, "B": 0}
    draws = 0
    round_teams = []
    round_a_sides = []
    for rd, sm in zip(rounds, round_sides):
        sm0 = sm or first
        a_t = sum(1 for sid in team_a if sm0.get(sid) == "T")
        b_t = sum(1 for sid in team_b if sm0.get(sid) == "T")
        round_a_sides.append("T" if a_t >= b_t else "CT")
        winner = rd.get("winner")
        if winner not in ("T", "CT"):
            draws += 1
            round_teams.append("DRAW")
            continue
        sm = sm or first
        a = sum(1 for sid in team_a if sm.get(sid) == winner)
        b = sum(1 for sid in team_b if sm.get(sid) == winner)
        if a == 0 and b == 0:
            draws += 1
            round_teams.append("DRAW")
        elif a >= b:
            wins["A"] += 1
            round_teams.append("A")
        else:
            wins["B"] += 1
            round_teams.append("B")

    end = round_sides[-1] or first

    def team_at(side):
        a = sum(1 for sid in team_a if end.get(sid) == side)
        b = sum(1 for sid in team_b if end.get(sid) == side)
        return "A" if a >= b else "B"

    side_team = {"T": team_at("T"), "CT": team_at("CT")}
    side_score = {"T": wins[side_team["T"]], "CT": wins[side_team["CT"]]}
    return side_score, draws, wins, side_team, round_teams, round_a_sides


def _side(team_num):
    return SIDE.get(int(_num(team_num, 0) or 0))


def _equipment_value(inventory):
    total = 0
    for item in inventory or []:
        if not isinstance(item, str) or item.endswith("Knife") or "Bayonet" in item:
            continue
        total += WEAPON_PRICES.get(item, 0)
    return total


NADE_BITS = {
    "Smoke Grenade": 1,
    "Flashbang": 2,
    "Molotov": 4,
    "Incendiary Grenade": 4,
    "High Explosive Grenade": 8,
    "Decoy Grenade": 16,
}


def _nade_mask(inventory):
    mask = 0
    for item in inventory or []:
        mask |= NADE_BITS.get(item, 0)
        if item == "Kevlar + Helmet":
            mask |= 32  # bit 5 = helmet
    return mask


PRIMARY_HINTS = ("AK-47", "M4A4", "M4A1-S", "M4A1", "AWP", "SSG 08", "AUG", "SG 553",
                 "Galil AR", "FAMAS", "G3SG1", "SCAR-20", "MP9", "MAC-10", "MP7",
                 "MP5-SD", "UMP-45", "P90", "PP-Bizon", "Nova", "XM1014", "MAG-7",
                 "Sawed-Off", "M249", "Negev")
PISTOL_HINTS = ("Glock-18", "USP-S", "P2000", "P250", "Five-SeveN", "Tec-9",
                "Desert Eagle", "Dual Berettas", "R8 Revolver", "CZ75-Auto")


KILL_WEAPON_ALIAS = {
    "usp_silencer": "usp_s", "hkp2000": "p2000", "galilar": "galil", "sg556": "sg553",
    "m4a1_silencer": "m4a1_s", "cz75a": "cz75a", "tec9": "tec9", "elite": "elite",
    "sawedoff": "sawedoff", "mag7": "mag7", "mp5sd": "mp5sd",
}


def _wnorm(name):
    """normalise a weapon name (engine id or display name) to one comparable key."""
    if not name:
        return ""
    key = str(name).strip().lower().replace("weapon_", "")
    key = key.replace("-", "").replace(" ", "").replace("_", "")
    for raw, short in KILL_WEAPON_ALIAS.items():
        if raw.replace("_", "") == key:
            return short
    key = KILL_WEAPON_ALIAS.get(key, key)
    return key.replace("_", "")


def attribute_weapon_origins(kills, rows_by_tick, round_start, rate, purchases):
    """Heuristic provenance: a gun used by A is 'picked up' when B died nearby-ish
    recently while holding the same weapon and A never bought one this round."""
    drops = []
    bought = {}
    for pu in purchases:
        bought.setdefault((pu["round"], pu["steamid"]), set()).add(_wnorm(pu["weapon"]))

    _inv_calls = {"n": 0}

    def inventory_at(tick):
        keys = [t for t in rows_by_tick if t <= tick]
        if not keys:
            return {}
        rows_ = rows_by_tick[max(keys)]
        return {str(r["steamid"]): [str(i) for i in (r.get("inventory") or [])]
                for r in rows_}

    import os as _os
    _dbg = _os.environ.get("ROUNDLAB_DEBUG_ORIGIN") == "1"
    _stats = {"drops": 0, "cand": 0, "own": 0, "dist": 0, "time": 0}
    for k in kills:
        rnd = k["round"]
        atk, vic = k.get("attackerSteamid"), k.get("victimSteamid")
        w = _wnorm(k.get("weapon"))
        own = bought.get((rnd, atk), set())
        cand = None
        for d in reversed(drops):
            if d["used"] or d["round"] != rnd:
                continue
            if _wnorm(d["weapon"]) != w or d["from"] == atk:
                continue
            if k["sec"] - d["sec"] > 30:
                _stats["time"] += 1
                continue
            if w in own:            # he bought one himself -> keep it simple
                _stats["own"] += 1
                continue
            cand = d
            break
        if cand:
            cand["used"] = True
            cand["to"] = atk
            k["originPlayer"] = cand["fromName"] or cand["from"]
            k["originSec"] = cand["sec"]
            k["originKind"] = "pickup"
            _stats["cand"] += 1
        else:
            k["originPlayer"] = None
            k["originKind"] = None

        # the victim drops everything he carried (search back: dead players may be
        # missing from the exact kill tick)
        carried = []
        for back in sorted((t for t in rows_by_tick if t <= k["tick"]), reverse=True)[:24]:
            for r in rows_by_tick[back]:
                if str(r["steamid"]) == vic:
                    carried = [str(i) for i in (r.get("inventory") or [])]
                    break
            if carried:
                break
        for item in carried:
            if _wnorm(item) in ("c4", "vest", "vesthelm", "kevlar", "defuser", "taser"):
                continue
            _stats["drops"] += 1
            drops.append({"round": rnd, "weapon": item, "from": vic,
                          "fromName": k.get("victim"), "sec": k["sec"],
                          "used": False})
    return kills


def reverses(seq):
    return list(seq)


WEAPON_SUFFIX_RE = re.compile(r"_(vip|alt|lastshot|off|on|secondary|primary|prefab|bonus|silenced?|custom)\w*$")


def clean_weapon(name):
    """Strip engine state suffixes ('galilar_vip' -> 'galilar'); keeps real ids like
    m4a1_silencer / usp_silencer intact."""
    if not name:
        return ""
    key = str(name).strip().lower().replace("weapon_", "")
    if key in KILL_WEAPON_ALIAS or key in ("m4a1_silencer", "usp_silencer", "usp_s", "m4a1_s"):
        return key
    m = WEAPON_SUFFIX_RE.search(key)
    if m:
        key = key[:m.start()]
    return key


def weapon_kind(weapon):
    """taser / knife / grenade / gun, from the engine weapon id."""
    w = str(weapon or "").lower()
    if "taser" in w or "zeus" in w:
        return "taser"
    if w.startswith("knife") or "bayonet" in w or "butterfly" in w or "karambit" in w:
        return "knife"
    if "grenade" in w or w in ("inferno", "molotov", "flashbang", "hegrenade", "smokegrenade", "incgrenade", "decoy"):
        return "grenade"
    return "gun"


TITLES = {"taserKills": "杨永信", "knifeKills": "白刃战神",
          "taserDeaths": "雷电法王", "knifeDeaths": "磨刀石"}


def special_stats(kills, name_of):
    stat = {"taserKills": {}, "knifeKills": {}, "taserDeaths": {}, "knifeDeaths": {}}
    for k in kills:
        kind = k.get("kind") or weapon_kind(k.get("weapon"))
        a, v = k.get("attackerSteamid"), k.get("victimSteamid")
        if kind == "taser":
            if a: stat["taserKills"][a] = stat["taserKills"].get(a, 0) + 1
            if v: stat["taserDeaths"][v] = stat["taserDeaths"].get(v, 0) + 1
        elif kind == "knife":
            if a: stat["knifeKills"][a] = stat["knifeKills"].get(a, 0) + 1
            if v: stat["knifeDeaths"][v] = stat["knifeDeaths"].get(v, 0) + 1
    titles = []
    for key, title in TITLES.items():
        bucket = stat[key]
        if not bucket:
            continue
        sid = sorted(bucket.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
        titles.append({"steamid": sid, "name": name_of(sid), "title": title, "count": bucket[sid]})
    return stat, titles


def display_weapon(active, inventory):
    """HUD shows the held weapon; knife/taser are kept (never replaced by a rifle)."""
    if active in PRIMARY_HINTS or active in PISTOL_HINTS:
        return active
    if weapon_kind(active) in ("taser", "knife"):
        return active
    inv = [i for i in (inventory or []) if isinstance(i, str)]
    for name in PRIMARY_HINTS:
        if name in inv:
            return name
    for name in PISTOL_HINTS:
        if name in inv:
            return name
    if active in ("C4 Explosive", "C4"):
        return "C4 Explosive"
    return active or ""


def _buy_label(equip_avg, pistol_round):
    if pistol_round:
        return "pistol"
    if equip_avg >= 3400:
        return "full"
    if equip_avg >= 1900:
        return "force"
    return "eco"


def _probe_tick_rate(d, tick0):
    """ticks per second from two nearby samples (demoparser2 seeks for tiny tick lists)."""
    try:
        df = d.parser.parse_ticks(wanted_props=["game_time"], ticks=[int(tick0), int(tick0) + 320])
        rows = df.to_dict("records")
        by_player = {}
        for r in rows:
            sid = str(r.get("steamid"))
            by_player.setdefault(sid, []).append(r)
        for samples in by_player.values():
            if len(samples) < 2:
                continue
            a, b = samples[0], samples[1]
            dt = float(b["game_time"]) - float(a["game_time"])
            if dt > 1e-6:
                rate = int(round((float(b["tick"]) - float(a["tick"])) / dt))
                if 16 <= rate <= 256:
                    return rate
    except Exception:
        pass
    return 64


def _tick_rate(tk):
    """ticks per second, derived from game_time (the header has no tick rate)."""
    sample = tk.select(["tick", "game_time", "steamid"]).sort(["steamid", "tick"]).head(6000)
    rates, prev = [], None
    for r in sample.iter_rows(named=True):
        if prev and r["steamid"] == prev["steamid"]:
            dt = r["tick"] - prev["tick"]
            dg = (_num(r["game_time"]) or 0) - (_num(prev["game_time"]) or 0)
            if dt > 0 and dg > 1e-6:
                rates.append(dt / dg)
        prev = r
    if not rates:
        return 64
    rates.sort()
    return max(16, min(256, int(round(rates[len(rates) // 2]))))


def _px(meta, x, y):
    if meta is None or x is None or y is None:
        return None
    return [round((x - meta["pos_x"]) / meta["scale"], 1),
            round((meta["pos_y"] - y) / meta["scale"], 1)]


def _site_from_area(area):
    if not area:
        return None
    a = str(area).lower()
    if "bombsitea" in a or a.endswith("a site"):
        return "A"
    if "bombsiteb" in a or a.endswith("b site"):
        return "B"
    return None


def _site_from_landmarks(meta, x, y):
    if not meta or x is None or y is None:
        return None
    best, best_d = None, 1e18
    for name, lm in (meta.get("landmarks") or {}).items():
        d = (lm[0] - x) ** 2 + (lm[1] - y) ** 2
        if d < best_d:
            best, best_d = ("A" if name == "bombA" else "B"), d
    return best if best_d < 170 ** 2 else None


def parse(demo_path, run_dir, radar_meta, mode="pro", my_id="", progress=None):
    demo_path = Path(demo_path)
    run_dir = Path(run_dir)
    run_dir.mkdir(parents=True, exist_ok=True)
    say = progress or (lambda *a: None)
    t_start = time.time()
    warnings = []

    say("打开 demo", 6)
    d = Demo(str(demo_path))
    header = d.parse_header()
    game_map = header.get("map_name") or "unknown"
    meta = (radar_meta or {}).get(game_map)

    say("解析回合 / 击杀 / 伤害 / 道具", 14)
    ev = d.parse_events(
        ["round_start", "round_freeze_end", "round_end", "player_death", "player_hurt",
         "bomb_planted", "bomb_defused", "bomb_exploded",
         "smokegrenade_detonate", "flashbang_detonate", "inferno_startburn", "hegrenade_detonate",
         "item_purchase"],
        ["X", "Y", "Z", "team_num"],
        ["total_rounds_played", "entityid", "is_warmup_period", "dmg_health", "site"],
    )

    def rows(name):
        df = ev.get(name)
        if df is None or df.shape[0] == 0:
            return []
        if "is_warmup_period" in df.columns:
            df = df.filter(pl.col("is_warmup_period") != True)  # noqa: E712
        return df.to_dicts()

    freeze = sorted(rows("round_freeze_end"), key=lambda r: r["tick"])
    ends = sorted(rows("round_end"), key=lambda r: r["tick"])
    if not freeze or not ends:
        raise RuntimeError("没有解析到回合边界（round_freeze_end / round_end 都为空）")

    rounds = []
    for fe in freeze:
        end = next((e for e in ends if e["tick"] > fe["tick"]), None)
        if not end:
            continue
        rounds.append({"num": len(rounds) + 1, "start_tick": int(fe["tick"]),
                       "end_tick": int(end["tick"]), "winner": end.get("winner") or "?",
                       "reason": end.get("reason")})
    if not rounds:
        raise RuntimeError("回合配对失败")

    def round_of(tick):
        for r in rounds:
            if r["start_tick"] <= tick <= r["end_tick"]:
                return r
        return None

    say("采样站位", 30)
    deaths = rows("player_death")
    hurts = rows("player_hurt")
    grenade_rows = {name: rows(name) for name in GRENADE_KIND}
    plants_raw = rows("bomb_planted")

    # rate probe: two ticks are enough, and demoparser2 seeks instead of decoding everything
    rate = _probe_tick_rate(d, rounds[0]["start_tick"])
    needed = set()
    for rd in rounds:
        rd["duration"] = round((rd["end_tick"] - rd["start_tick"]) / rate, 1)
        for step in (rate // SAMPLE_HZ, rate // DETAIL_HZ):
            step = max(1, step)
            needed.update(range(rd["start_tick"], rd["end_tick"] + 1, step))
        needed.add(rd["end_tick"])
        needed.add(max(1, rd["start_tick"] - rate))  # money before the buy
    needed.update(int(k["tick"]) for k in deaths)
    needed.update(int(p["tick"]) for p in plants_raw)
    for name in grenade_rows:
        needed.update(int(g["tick"]) for g in grenade_rows[name])

    # sample only the ticks we need (awpy's own demoparser2 handle supports tick seeking);
    # falls back to the full decode + filter path if that call is unavailable.
    tick_list = sorted(needed)
    try:
        tk = pl.from_pandas(d.parser.parse_ticks(
            wanted_props=["X", "Y", "Z", "health", "armor_value", "team_num", "is_alive",
                          "yaw", "last_place_name", "inventory", "balance", "game_time",
                          "active_weapon_name"],
            ticks=tick_list,
        ))
    except Exception as exc:  # noqa: BLE001 - keep the old road working
        print(f"[parse] tick seeking unavailable ({type(exc).__name__}), full decode", flush=True)
        tk = d.parse_ticks(
            ["X", "Y", "Z", "health", "armor_value", "team_num", "is_alive", "yaw",
             "last_place_name", "inventory", "balance"],
            ["game_time"],
        )
    tk = tk.filter(pl.col("team_num").cast(pl.Int64, strict=False).is_in([2, 3]))
    rows_by_tick = {}
    for r in tk.to_dicts():
        rows_by_tick.setdefault(int(r["tick"]), []).append(r)
    del tk

    # roster (freeze ticks include all ten players)
    roster = {}
    presence = {}
    for tick_rows in rows_by_tick.values():
        for r in tick_rows:
            sid = str(r["steamid"])
            presence[sid] = presence.get(sid, 0) + 1
            if sid not in roster:
                roster[sid] = {"steamid": sid, "name": r.get("name"), "side": _side(r.get("team_num"))}
    players_sorted = sorted(roster.values(), key=lambda p: (p["side"] != "T", p["name"] or ""))
    index_of = {p["steamid"]: i for i, p in enumerate(players_sorted)}

    def area_of(tick, steamid):
        for r in rows_by_tick.get(int(tick)) or []:
            if str(r["steamid"]) == str(steamid):
                return r.get("last_place_name")
        return None

    # ---------------------------------------------------------------- kills
    say("计算击杀与交火", 46)
    plants = []
    for b in plants_raw:
        tick = int(b["tick"])
        rd = round_of(tick)
        if not rd:
            continue
        ppx = _px(meta, _num(b.get("user_X")), _num(b.get("user_Y")))
        site = (_site_from_area(area_of(tick, b.get("user_steamid")))
                or _site_from_landmarks(meta, *(ppx or (None, None))))
        plants.append({"round": rd["num"], "site": site,
                       "sec": round((tick - rd["start_tick"]) / rate, 1),
                       "px": ppx, "player": b.get("user_name")})
    plant_site = {p["round"]: p["site"] for p in plants if p.get("site")}

    kills, assists = [], {}
    for k in deaths:
        tick = int(k["tick"])
        rd = round_of(tick)
        if not rd:
            continue
        vx, vy = _num(k.get("user_X")), _num(k.get("user_Y"))
        vpx = _px(meta, vx, vy)
        site = (_site_from_area(area_of(tick, k.get("user_steamid")))
                or _site_from_landmarks(meta, *(vpx or (None, None)))
                or plant_site.get(rd["num"]))
        kills.append({
            "round": rd["num"], "tick": tick,
            "sec": round((tick - rd["start_tick"]) / rate, 1),
            "attackerSteamid": str(k.get("attacker_steamid") or "") or None,
            "attacker": k.get("attacker_name"),
            "attackerSide": _side(k.get("attacker_team_num")),
            "victimSteamid": str(k.get("user_steamid") or "") or None,
            "victim": k.get("user_name"), "victimSide": _side(k.get("user_team_num")),
            "weapon": clean_weapon(k.get("weapon")),
            "weaponRaw": k.get("weapon"),
            "kind": weapon_kind(clean_weapon(k.get("weapon"))),
            "icon": ("taser.png" if weapon_kind(clean_weapon(k.get("weapon"))) == "taser"
                     else "knife.png" if weapon_kind(clean_weapon(k.get("weapon"))) == "knife" else None),
            "headshot": bool(k.get("headshot")),
            "traded": bool(k.get("is_trade")) if "is_trade" in k else None,
            "apx": _px(meta, _num(k.get("attacker_X")), _num(k.get("attacker_Y"))),
            "vpx": vpx, "site": site, "dmg": _num(k.get("dmg_health")),
        })
        ass = str(k.get("assister_steamid") or "")
        if ass:
            assists[ass] = assists.get(ass, 0) + 1
    kills.sort(key=lambda k: (k["round"], k["tick"]))

    # ---------------------------------------------------------------- damage
    dmg_round, dmg_player = {}, {}
    damage_events = []
    # effective damage: a hit can only remove the victim's remaining HP in that round
    hp_left = {}
    for h in sorted(hurts, key=lambda x: int(x["tick"])):
        rd = round_of(int(h["tick"]))
        side = _side(h.get("attacker_team_num"))
        victim_side = _side(h.get("user_team_num"))
        if not rd or side not in ("T", "CT"):
            continue
        atk = str(h.get("attacker_steamid") or "")
        vic = str(h.get("user_steamid") or "")
        if not atk or atk == vic:            # suicide / world damage
            continue
        if victim_side in ("T", "CT") and victim_side == side:
            continue                          # friendly fire does not count for ADR
        val = _num(h.get("dmg_health"), 0) or 0
        if val <= 0:
            continue
        hkey = (rd["num"], vic)
        left = hp_left.get(hkey, 100.0)
        val = min(val, max(0.0, left))
        if val <= 0:
            continue
        hp_left[hkey] = max(0.0, left - val)
        dmg_round.setdefault(rd["num"], {"T": 0.0, "CT": 0.0})[side] += val
        if atk in index_of:
            dmg_player[atk] = dmg_player.get(atk, 0.0) + val
            damage_events.append({
                "r": rd["num"],
                "s": round((int(h["tick"]) - rd["start_tick"]) / rate, 1),
                "p": atk,
                "d": int(val),
            })

    # ---------------------------------------------------------------- economy
    say("计算经济", 60)
    economy = {}
    for rd in rounds:
        start_rows = rows_by_tick.get(rd["start_tick"]) or []
        equip = {"T": [], "CT": []}
        bal = {"T": [], "CT": []}
        for r in start_rows:
            side = _side(r.get("team_num"))
            if side:
                equip[side].append(_equipment_value(r.get("inventory")))
                bal[side].append(_num(r.get("balance"), 0) or 0)
        prev_tick = max(1, rd["start_tick"] - rate)
        prev_rows = rows_by_tick.get(prev_tick) or []
        prev_bal = {"T": [], "CT": []}
        for r in prev_rows:
            side = _side(r.get("team_num"))
            if side:
                prev_bal[side].append(_num(r.get("balance"), 0) or 0)
        pistol = rd["num"] <= 1
        economy[rd["num"]] = {}
        for side in ("T", "CT"):
            n = max(1, len(equip[side]))
            total_eq = sum(equip[side])
            avg = total_eq / n
            # "spend" = what the buy is worth this round (money delta across freeze is not
            # observable in awpy 2.0.1; equipment value is the honest proxy)
            spend = int(total_eq)
            damage = dmg_round.get(rd["num"], {}).get(side, 0.0)
            economy[rd["num"]][side] = {
                "equipment": int(total_eq),
                "equipmentAvg": int(avg),
                "spend": spend,
                "damage": int(damage),
                "buy": _buy_label(avg, pistol),
                "efficiency": round(damage / max(1.0, total_eq / 1000.0), 1) if total_eq else 0.0,
            }

    # ---------------------------------------------------------------- positions
    say("整理回放位置", 72)

    def _hud_weapon(r):
        return display_weapon(str(r.get("active_weapon_name") or ""), r.get("inventory"))

    weapon_names = sorted({
        w for rows in rows_by_tick.values() for w in (_hud_weapon(r) for r in rows) if w
    })
    weapon_index = {name: i + 1 for i, name in enumerate(weapon_names)}  # 0 = unknown

    def frames_for(rd, step):
        out = []
        for tick in range(rd["start_tick"], rd["end_tick"] + 1, max(1, step)):
            frame = []
            for r in rows_by_tick.get(tick) or []:
                sid = str(r["steamid"])
                if sid not in index_of:
                    continue
                pxy = _px(meta, _num(r.get("X")), _num(r.get("Y")))
                if not pxy:
                    continue
                frame.append([
                    index_of[sid], pxy[0], pxy[1],
                    int(_num(r.get("health"), 0) or 0),
                    1 if r.get("is_alive") else 0,
                    round(_num(r.get("yaw"), 0) or 0, 1),
                    int(_num(r.get("armor_value"), 0) or 0),
                    int(_num(r.get("balance"), 0) or 0),
                    weapon_index.get(_hud_weapon(r), 0),
                    _nade_mask(r.get("inventory")),
                ])
            if frame:
                out.append({"sec": round((tick - rd["start_tick"]) / rate, 1), "rows": frame})
        return out

    purchases = []
    for pu in rows("item_purchase"):
        rdp = round_of(int(pu["tick"]))
        if not rdp:
            continue
        purchases.append({
            "round": rdp["num"],
            "steamid": str(pu.get("steamid") or ""),
            "weapon": pu.get("item_name") or pu.get("weapon") or "",
            "sec": round((int(pu["tick"]) - rdp["start_tick"]) / rate, 1),
        })
    kills = attribute_weapon_origins(kills, rows_by_tick, round_of, rate, purchases)

    positions = [{"round": rd["num"], "frames": frames_for(rd, rate // SAMPLE_HZ)} for rd in rounds]

    # ---------------------------------------------------------------- grenades
    say("整理道具", 82)
    grenades = []
    for name, kind in GRENADE_KIND.items():
        for g in grenade_rows[name]:
            rd = round_of(int(g["tick"]))
            if not rd:
                continue
            pxy = _px(meta, _num(g.get("x")), _num(g.get("y")))
            if not pxy:
                continue
            grenades.append({"round": rd["num"], "type": kind, "thrower": g.get("user_name"),
                             "side": _side(g.get("user_team_num")), "px": pxy,
                             "sec": round((int(g["tick"]) - rd["start_tick"]) / rate, 1)})

    say("写入回合细节（2 Hz）", 88)
    for rd in rounds:
        detail = {"round": rd["num"], "winner": rd["winner"], "duration": rd["duration"],
                  "frames": frames_for(rd, rate // DETAIL_HZ),
                  "kills": [k for k in kills if k["round"] == rd["num"]],
                  "grenades": [g for g in grenades if g["round"] == rd["num"]],
                  "plants": [p for p in plants if p["round"] == rd["num"]]}
        (run_dir / f"round-{rd['num']}.json").write_text(json.dumps(detail, ensure_ascii=False),
                                                         encoding="utf-8")

    # ---------------------------------------------------------------- players
    say("汇总选手数据", 93)
    # ---- strict roster: only real players (no coaches/spectators/subs) ----
    min_presence = max(1, int(0.5 * max(1, len(rounds))))
    eligible = [x for x in roster.values()
                if x["side"] in ("T", "CT") and presence.get(x["steamid"], 0) >= min_presence]
    kept, excluded = [], []
    for side_name in ("T", "CT"):
        side_players = sorted([x for x in eligible if x["side"] == side_name],
                              key=lambda x: -presence.get(x["steamid"], 0))
        kept.extend(side_players[:5])
        excluded.extend(p["name"] for p in side_players[5:])
    leftovers = [x for x in roster.values() if x not in kept]
    excluded.extend(p.get("name") for p in leftovers if p.get("name"))
    if kept:
        players_sorted = sorted(kept, key=lambda p: (p["side"] != "T", p["name"] or ""))
        index_of = {p["steamid"]: i for i, p in enumerate(players_sorted)}

    total_rounds = len(rounds)
    stats = {p["steamid"]: {"kills": 0, "deaths": 0, "assists": assists.get(p["steamid"], 0),
                            "hk": 0, "ok": 0, "od": 0, "multi": {}, "damage": 0.0}
             for p in players_sorted}
    per_round = {}
    for k in kills:
        per_round.setdefault(k["round"], []).append(k)
        a, v = k.get("attackerSteamid"), k.get("victimSteamid")
        if a in stats:
            stats[a]["kills"] += 1
            stats[a]["hk"] += 1 if k["headshot"] else 0
        if v in stats:
            stats[v]["deaths"] += 1
    for rd_num, ks in per_round.items():
        first = ks[0]
        if first.get("attackerSteamid") in stats:
            stats[first["attackerSteamid"]]["ok"] += 1
        if first.get("victimSteamid") in stats:
            stats[first["victimSteamid"]]["od"] += 1
        by_att = {}
        for k in ks:
            a = k.get("attackerSteamid")
            if a:
                by_att[a] = by_att.get(a, 0) + 1
        for a, n in by_att.items():
            if n >= 2 and a in stats:
                stats[a]["multi"][str(n)] = stats[a]["multi"].get(str(n), 0) + 1

    team_a_ids = {x["steamid"] for x in players_sorted if x.get("side") == "T"}
    players = []
    for p in players_sorted:
        s = stats[p["steamid"]]
        kast_rounds = 0
        for rd in rounds:
            ks = per_round.get(rd["num"], [])
            involved = any(k.get("attackerSteamid") == p["steamid"] or k.get("assisterSteamid") == p["steamid"] for k in ks)
            died = any(k.get("victimSteamid") == p["steamid"] for k in ks)
            if involved or not died:
                kast_rounds += 1
        dmg = dmg_player.get(p["steamid"], 0.0)
        adr = round(dmg / max(1, total_rounds), 1)
        players.append({
            "steamid": p["steamid"], "name": p["name"], "side": p["side"],
            "team": ("A" if p["steamid"] in team_a_ids else "B"),
            "kills": s["kills"], "deaths": s["deaths"], "assists": s["assists"],
            "headshotKills": s["hk"],
            "headshotPct": round(100.0 * s["hk"] / max(1, s["kills"]), 1),
            "openingKills": s["ok"], "openingDeaths": s["od"],
            "multi": s["multi"], "damage": round(dmg, 1), "adr": adr,
            "kast": round(100.0 * kast_rounds / max(1, total_rounds), 1),
            "kpr": round(s["kills"] / max(1, total_rounds), 2),
            "survivalPct": round(100.0 * (total_rounds - s["deaths"]) / max(1, total_rounds), 1),
            "openingRate": round(100.0 * s["ok"] / max(1, total_rounds), 1),
            "avatar": f"/api/avatar/{p['steamid']}",
            "metrics": {"kpr": s["kills"] / max(1, total_rounds), "adr": adr,
                        "kast": round(100.0 * kast_rounds / max(1, total_rounds), 1),
                        "opening": round(100.0 * s["ok"] / max(1, total_rounds), 1),
                        "hs": round(100.0 * s["hk"] / max(1, s["kills"]), 1),
                        "survival": round(100.0 * (total_rounds - s["deaths"]) / max(1, total_rounds), 1)},
        })

    # score must follow TEAMS, not sides: teams swap sides at halftime
    round_sides = []
    for rd in rounds:
        sm = {}
        for row in rows_by_tick.get(rd["start_tick"]) or []:
            side = _side(row.get("team_num"))
            if side:
                sm[str(row["steamid"])] = side
        round_sides.append(sm)
    score, draws, team_wins, side_team, round_teams, round_a_sides = compute_team_scores(rounds, round_sides)
    _names = {p["steamid"]: p.get("name") for p in players_sorted}
    stat_t, titles_t = special_stats(kills, lambda sid: _names.get(sid, sid))

    replay = {
        "runId": run_dir.name, "map": game_map, "mode": mode, "myId": my_id,
        "awpy": "2.0.1", "tickRate": rate,
        "frameSchema": 2, "weaponTable": weapon_names,
        "mapSupported": bool(meta),
        "nukeLayered": game_map == "de_nuke",
        "radar": ({"image": meta["image"], "size": meta.get("size", 1024),
                   "scale": meta.get("scale"),
                   "landmarks": meta.get("landmarks", {})} if meta else None),
        "teams": {"T": {"name": "Terrorists", "score": score["T"]},
                  "CT": {"name": "Counter-Terrorists", "score": score["CT"]}},
        "players": players,
        "rounds": [{"num": rd["num"], "winner": rd["winner"], "reason": rd["reason"],
                    "duration": rd["duration"],
                    "winTeam": round_teams[i] if i < len(round_teams) else "DRAW",
                    "teamASide": round_a_sides[i] if i < len(round_a_sides) else "T",
                    **economy.get(rd["num"], {})} for i, rd in enumerate(rounds)],
        "kills": kills,
        "damageEvents": damage_events,
        "positions": positions,
        "grenades": grenades,
        "plants": plants,
        "meta": {"roundCount": total_rounds, "elapsed": round(time.time() - t_start, 1),
                 "warnings": warnings,
                 "durationSec": round(sum(rd["duration"] for rd in rounds), 0),
                 "draws": draws, "teamWins": team_wins, "sideTeam": side_team,
                 "scoreMethod": "round_end + halftime-aware team attribution",
                 "scoreSchema": 2,
                 "excludedPlayers": [n for n in excluded if n],
                 "weaponPickupKills": sum(1 for k in kills if k.get("originPlayer")),
                 "specialStats": {"taserKills": stat_t["taserKills"], "knifeKills": stat_t["knifeKills"],
                                  "taserDeaths": stat_t["taserDeaths"], "knifeDeaths": stat_t["knifeDeaths"],
                                  "titles": titles_t},
                 "weaponChains": [
                     {"weapon": w, "from": f, "to": t, "kills": n}
                     for (w, f, t), n in sorted(
                         Counter((k.get("weapon"), k.get("originPlayer"), k.get("attacker"))
                                 for k in kills if k.get("originPlayer")).items(),
                         key=lambda kv: -kv[1])[:5]
                 ]},
    }
    (run_dir / "replay.json").write_text(json.dumps(replay, ensure_ascii=False), encoding="utf-8")
    summary = {"runId": run_dir.name, "map": game_map, "players": len(players),
               "rounds": total_rounds, "kills": len(kills), "grenades": len(grenades),
               "elapsed": replay["meta"]["elapsed"], "warnings": warnings}
    return replay, summary