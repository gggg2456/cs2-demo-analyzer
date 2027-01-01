/* CS2 Demo Analyzer - analysis page: HUD, charts, AI coach. No frameworks. */
const $ = (id) => document.getElementById(id);
const SIDE_COLOR = { T: "#f4c33c", CT: "#4ea1ff" };

/* fixed per-player colours: same hue on cards and on the map */
const PLAYER_COLORS = ["#c792ea", "#7ee787", "#ffd166", "#4ea1ff", "#ff8fa3",
  "#5ce1e6", "#f5a97f", "#b3f36b", "#f472b6", "#a3b18a"];

function playerColor(p) {
  if (!p) return "#8b9ab0";
  const i = state.players.findIndex((x) => x.steamid === p.steamid);
  return PLAYER_COLORS[(i < 0 ? 0 : i) % PLAYER_COLORS.length];
}
function focusIndex() { return state.players.findIndex((p) => p.steamid === state.focusId); }
function nadeScale() { return (state.replay && state.replay.radar && state.replay.radar.scale) || 5.0; }

const RADAR = 1024;

const state = {
  boot: null, replay: null, players: [], bySteam: new Map(),
  tab: "path", heatMode: "density", heatSide: "all", heatPlayer: "all",
  viewMode: "single", focusId: null, teamSide: "T", pathView: "all",
  radarA: null, radarB: null,
  pathRound: 1, pathDetail: null, pathT: 0, pathPlaying: false, pathSpeed: 1, pathRaf: 0,
  pathZoom: 1, pathPanX: 0, pathPanY: 0, mapMode: "2d", highlightEnd: null,
  currentRound: 1, currentFrameIndex: 0,
  findings: [], llmConfigured: false,
  tone: "coach", live: { round: null, at: 0, text: "" },
};

const radarImg = new Image();
let radarReady = false;

/* ------------------------------------------------------------------ utils */
function toast(msg, ms = 3400) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms);
}
function money(v) {
  if (v === null || v === undefined) return "—";
  return v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${v}`;
}
function initials(name) {
  const s = (name || "?").trim();
  return s.slice(0, 2).toUpperCase();
}
function hashColor(str) {
  let h = 0;
  for (let i = 0; i < (str || "").length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 55% 45%)`;
}
async function api(path, opt) {
  const r = await fetch(path, opt);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

/* ------------------------------------------------------------------ avatars */
function mountAvatar(box, p) {
  box.innerHTML = "";
  box.style.background = hashColor(p.name || p.steamid || "?");
  box.textContent = initials(p.name);
  const src = p.photo || (p.steamid ? `/api/avatar/${p.steamid}` : null);
  if (!src) return;
  const img = new Image();
  let settled = false;
  const fail = () => { if (!settled) { settled = true; img.remove(); } };
  img.onload = () => {
    if (settled || !img.naturalWidth) return;
    settled = true;
    box.textContent = "";
    box.appendChild(img);
  };
  img.onerror = fail;
  img.src = src;
  setTimeout(() => { if (!settled && (!img.complete || !img.naturalWidth)) fail(); }, 6000);
}

/* ------------------------------------------------------------------ load */
async function boot() {
  let bootInfo = null;
  try { bootInfo = JSON.parse(sessionStorage.getItem("cs2run") || "null"); } catch (e) { bootInfo = null; }
  if (!bootInfo || !bootInfo.runId) {
    const pending = sessionStorage.getItem("cs2run_boot");
    if (!pending) { location.href = "/"; return; }
    bootInfo = JSON.parse(pending);
  }
  state.boot = bootInfo;
  const replay = await api(`/api/replay/${bootInfo.runId}`);
  state.replay = replay;
  state.players = replay.players || [];
  state.bySteam = new Map(state.players.map((p) => [p.steamid, p]));
  state.radarA = state.players[0]?.steamid || null;
  state.radarB = state.players[5]?.steamid || state.players[1]?.steamid || null;

  state.focusId = state.focusId || (state.players[0] && state.players[0].steamid) || null;
  renderHeader();
  renderPlayerCards();
  syncViewUI();
  renderViewBar();
  if (replay.radar) {
    radarImg.onload = () => { radarReady = true; drawHeatmap(); drawPath(); };
    radarImg.onerror = () => { radarReady = false; drawHeatmap(); drawPath(); };
    radarImg.src = replay.radar.image;
  }
  fillSelectors();
  renderEconomy();
  renderMatrix();
  renderRadar();
  $("backBtn")?.addEventListener("click", backToUpload);
initPath();
if (state.tab === "path" && !state.pathDetail) loadRoundDetail(state.pathRound);
bindMapView();
bindKeyboardShortcuts();
bindDeepPanel();
  initStory();
  $("shareBtn")?.addEventListener("click", sharePoster);
  state.tone = localStorage.getItem("cs2tone") === "roast" ? "roast" : "coach";
  document.querySelectorAll("#toneSeg button").forEach((b) => {
    b.classList.toggle("active", b.dataset.tone === state.tone);
  });
  $("coachLive")?.classList.toggle("roast", state.tone === "roast");
  renderLive();
  runAI();
}

/* ------------------------------------------------------------------ header + cards */
function applyTeamBadge(side) {
  const box = document.getElementById(side === "T" ? "logoT" : "logoCT");
  if (!box) return;
  const team = state.replay.teams?.[side] || {};
  const img = box.querySelector("img");
  const tag = box.querySelector(".tag");
  const reset = () => {
    box.classList.remove("has-logo");
    img.style.display = "none";
    img.removeAttribute("src");
    if (tag) tag.style.display = "";
  };
  reset();
  if (team.color) document.documentElement.style.setProperty(`--team-${side.toLowerCase()}`, team.color);
  if (!team.logo) return;
  img.onload = () => {
    if (!img.naturalWidth) return reset();
    box.classList.add("has-logo");
    img.style.display = "block";
    if (tag) tag.style.display = "none";
  };
  img.onerror = reset;
  img.src = team.logo;
  setTimeout(() => { if (!img.complete || !img.naturalWidth) reset(); }, 2500);
}


/* live scoreboard: only rounds already played up to the current timeline point */
function liveScore() {
  const r = state.replay;
  const rounds = r.rounds || [];
  const cur = state.pathRound || state.currentRound || 1;
  const detail = state.pathDetail;
  const curDur = (detail && detail.round === cur)
    ? (detail.duration || 0)
    : (rounds.find((x) => x.num === cur)?.duration || 0);
  const curDone = (state.pathT || 0) >= Math.max(0, curDur - 0.15);

  let A = 0, B = 0, counted = 0;
  rounds.forEach((rd) => {
    if (rd.num > cur) return;
    if (rd.num === cur && !curDone) return;
    const w = rd.winTeam;
    if (!w || w === "DRAW") return;
    if (w === "A") A += 1; else if (w === "B") B += 1;
    counted += 1;
  });
  const hasAttribution = rounds.some((rd) => rd.winTeam);
  if (!hasAttribution) {
    return { A: r.meta?.teamWins?.A ?? r.teams?.T?.score ?? 0,
             B: r.meta?.teamWins?.B ?? r.teams?.CT?.score ?? 0,
             cur, done: curDone, fallback: true };
  }
  return { A, B, cur, done: curDone, fallback: false };
}

/* which side is team A / B on in the given round (halftime aware) */
function sideOfTeam(team, round) {
  const rounds = state.replay?.rounds || [];
  const rd = rounds.find((x) => x.num === (round || state.pathRound || 1)) || rounds[0];
  const aSide = rd?.teamASide || "T";
  if (team === "A") return aSide;
  return aSide === "T" ? "CT" : "T";
}

function applyTeamSides() {
  const round = state.pathRound || state.currentRound || 1;
  const sideA = sideOfTeam("A", round), sideB = sideOfTeam("B", round);
  const tagT = $("sideTagT"), tagCT = $("sideTagCT");
  if (tagT) tagT.textContent = sideA;
  if (tagCT) tagCT.textContent = sideB;
  const wrapT = $("teamWrapT"), wrapCT = $("teamWrapCT");
  if (wrapT) { wrapT.classList.toggle("t", sideA === "T"); wrapT.classList.toggle("ct", sideA === "CT"); }
  if (wrapCT) { wrapCT.classList.toggle("t", sideB === "T"); wrapCT.classList.toggle("ct", sideB === "CT"); }
  document.querySelectorAll(".pcard").forEach((card) => {
    const team = card.dataset.team || "A";
    const side = team === "A" ? sideA : sideB;
    card.classList.toggle("t", side === "T");
    card.classList.toggle("ct", side === "CT");
  });
  const barT = $("teamTStat"), barC = $("teamCTStat");
  if (barT) { barT.classList.toggle("t", sideA === "T"); barT.classList.toggle("ct", sideA === "CT"); }
  if (barC) { barC.classList.toggle("t", sideB === "T"); barC.classList.toggle("ct", sideB === "CT"); }
}
function renderMapNotice() {
  const el = $("mapNotice");
  if (!el) return;
  const r = state.replay || {};
  if (r.mapSupported === false) {
    el.hidden = false;
    el.textContent = `暂不支持该地图的雷达显示（${(r.map || "unknown").replace(/^de_/, "")}）：右侧 K/D、ADR 与 AI 分析仍可正常使用`;
    return;
  }
  if (r.nukeLayered) {
    el.hidden = false;
    el.textContent = "Nuke：上下两层压缩在同一张雷达图上，当前为平面投影";
    return;
  }
  el.hidden = true;
  el.textContent = "";
}

function renderScoreboard() {
  const sc = liveScore();
  applyTeamSides();
  const sT = $("scoreT"), sCT = $("scoreCT");
  if (sT) sT.textContent = String(sc.A);
  if (sCT) sCT.textContent = String(sc.B);
  const hr = $("hudRound");
  if (hr) hr.textContent = `ROUND ${sc.cur}`;
  const total = state.replay.meta?.roundCount ?? 0;
  const tSec = (state.pathT || 0).toFixed(1);
  const meta = $("hudMeta");
  if (meta) meta.textContent = `第 ${sc.cur}/${total} 回合 · ${tSec}s · ${state.replay.tickRate ?? "?"} tick`;
  const mapEl = $("hudMap");
  if (mapEl) mapEl.textContent = (state.replay.map || "").replace(/^de_/, "").toUpperCase();
}

function renderHeader() {
  const r = state.replay;
  const tTeam = r.teams?.T || {};
  const ctTeam = r.teams?.CT || {};

  renderScoreboard();
  $("hudMap").textContent = (r.map || "").replace(/^de_/, "").toUpperCase();
  renderScoreboard();
  applyTeamBadge("T");
  applyTeamBadge("CT");
}



/* ---------------- per-weapon white silhouettes (64x24 viewBox) ---------------- */
const WEAPON_SHAPES = {
  ak47:    "M1 11h7l2-2h9l1-3h3l1 3h4l1-2h6v2h3l6 1v3h-7l-2 2h-7l-3 3-2 5h-5l2-6h-3l-3 3H9l2-5H4l-3 2z",
  m4a4:    "M1 11h6l2-2h10l1-3h4l1 3h5l1-1h3v2h5l3 1v3h-9l-2 2h-6l-2 4H17l2-5h-4l-3 3H6l1-4H1z",
  m4a1s:   "M1 11h5l2-2h9l1-3h4l1 3h4l1-1h2v2h4l3 1v3h-6l-2 1h-3l-1-3h-2l-1 4h-3l-4 3H8l2-5H4l-3 2z",
  galil:   "M1 12h5l3-3h9l1-3h3l1 3h4l2-1h4v2h4l5 1v3h-8l-2 2h-6l-3 4-1 4h-4l1-6h-3l-3 3H8l2-4H3z",
  famas:   "M2 11h6l2-3h9l1-3h4l1 3h5l1 2h4l3 1v3h-8l-2 2h-7l-2 4H14l1-6h-3l-2 3H5z",
  awp:     "M1 12h5l2-2h7l1-3h4l1 3h4l2-4h3v3h5l2-3h4l1 3h9l2 2v3h-8l-2 2h-5l-3 3-2 4h-4l1-6h-4l-3 3H9l2-5H4z",
  ssg08:   "M1 12h5l2-2h8l1-3h3l1 3h4l2-3h3v2h4l2-2h3l1 2h8l2 2v2h-8l-2 2h-5l-3 3-2 4h-4l1-6h-3l-3 3H9l2-5H4z",
  mac10:   "M4 10h10l2-3h6l1 3h5l2 2v3h-9l-2 2h-6l-2 4-2 4h-4l2-7H5z",
  mp9:     "M4 11h9l2-3h6l1 3h5l2 2v3h-9l-2 2h-5l-2 5h-4l2-7H6z",
  ump45:   "M3 11h9l2-2h7l1 3h5l2 2v3h-9l-2 2h-6l-2 5h-4l2-7H5z",
  glock:   "M8 9h16l3 3v3h-6l-2 5-4 3h-5l2-8H8z",
  usps:    "M6 9h14l2 3h9v4h-9l-1 2h-5l-2 5H9l2-8H6z",
  deagle:  "M7 8h16l3 3v4h-6l-2 6-4 2h-5l2-9H7z",
  tec9:    "M6 10h18l2-2h6v3h-3l-1 3h-4l-2 6-3 3h-4l2-9H6z",
  p2000:   "M8 9h15l3 3v3h-6l-2 6H9l2-8H8z",
  p250:    "M8 9h15l3 3v3h-6l-2 6H9l2-8H8z",
  fiveseven: "M7 9h16l3 3v3h-6l-2 6H9l2-8H7z",
  dual:    "M4 10h10l2 2h2l2-2h10l2 2v3h-5l-2 5H15l-1-5h-2l-2 5H6l2-5H4z",
  revolver:"M7 9h15l3 3v3h-5l-2 4-4 3H9l2-7H7z",
  knifec:  "M3 12h14l8-6 4 3-8 7 4 3-2 2-6-4H3z",
  knife_t: "M3 12h14l8-6 4 3-8 7 4 3-2 2-6-4H3z",
  grenade: "M26 6h10v5h5v9a7 7 0 0 1-7 7H23a7 7 0 0 1-7-7v-9h5z",
  c4:      "M20 8h20v14H20zM24 4h12v4H24z",
  default: "M1 11h7l2-2h10l1-3h4l1 3h5l1-1h3v2h5l3 1v3h-9l-2 2h-7l-2 4H18l2-5h-4l-3 3H7l1-4H1z",
};

/* specific weapon -> silhouette key (names as emitted by parse_full) */
const WEAPON_MAP = {
  "ak-47": "ak47",
  "m4a4": "m4a4", "m4a1": "m4a4", "m4a1-s": "m4a1s",
  "galil ar": "galil", "galil": "galil",
  "famas": "famas",
  "awp": "awp", "ssg 08": "ssg08", "sg 553": "ak47", "aug": "m4a4",
  "g3sg1": "awp", "scar-20": "awp",
  "mac-10": "mac10", "mp9": "mp9", "mp7": "mp9", "mp5-sd": "mp9", "ump-45": "ump45",
  "p90": "ump45", "pp-bizon": "mac10",
  "glock-18": "glock", "usp-s": "usps", "p2000": "p2000", "p250": "p250",
  "five-seveN": "fiveseven", "tec-9": "tec9", "desert eagle": "deagle",
  "dual berettas": "dual", "r8 revolver": "revolver", "cz75-auto": "p250",
  "knife": "knifec", "knife_t": "knife_t", "c4 explosive": "c4", "c4": "c4",
  "m249": "m4a4", "negev": "m4a4",
  "nova": "galil", "xm1014": "galil", "mag-7": "galil", "sawed-off": "galil",
};

/* display name -> local icon slug (assets/weapons/<slug>.png) */
const WEAPON_ICON = {
  "AK-47": "ak47", "M4A4": "m4a4", "M4A1-S": "m4a1_s", "Galil AR": "galil", "FAMAS": "famas",
  "AWP": "awp", "SSG 08": "ssg08", "AUG": "aug", "SG 553": "sg553", "G3SG1": "g3sg1", "SCAR-20": "scar20",
  "MAC-10": "mac10", "MP9": "mp9", "MP7": "mp7", "MP5-SD": "mp5sd", "UMP-45": "ump45", "P90": "p90",
  "PP-Bizon": "bizon",
  "Glock-18": "glock", "USP-S": "usp_s", "P2000": "p2000", "P250": "p250", "Five-SeveN": "fiveseven",
  "Tec-9": "tec9", "Desert Eagle": "deagle", "Dual Berettas": "elite", "R8 Revolver": "revolver",
  "CZ75-Auto": "cz75a",
  "Nova": "nova", "XM1014": "xm1014", "MAG-7": "mag7", "Sawed-Off": "sawedoff",
  "M249": "m249", "Negev": "negev",
};

function weaponKey(name) {
  const raw = String(name || "").trim().toLowerCase();
  if (WEAPON_MAP[raw]) return WEAPON_MAP[raw];
  if (raw.includes("knife") || raw.includes("bayonet") || raw.includes("karambit") || raw.includes("talon")) return "knifec";
  if (raw.includes("grenade") || raw.includes("molotov") || raw.includes("flash")) return "grenade";
  if (raw.includes("awp") || raw.includes("ssg") || raw.includes("scar") || raw.includes("g3sg1")) return "awp";
  if (raw.includes("ak") || raw.includes("galil")) return "ak47";
  if (raw.includes("m4")) return "m4a4";
  if (raw.includes("deagle") || raw.includes("desert")) return "deagle";
  if (raw.includes("glock")) return "glock";
  if (raw.includes("usp")) return "usps";
  if (raw.includes("tec")) return "tec9";
  if (raw.includes("mp") || raw.includes("mac") || raw.includes("ump") || raw.includes("p90")) return "mp9";
  return "default";
}

function weaponSvgInner(name) {
  const key = weaponKey(name);
  return `<path d="${WEAPON_SHAPES[key] || WEAPON_SHAPES.default}"></path>`;
}

function currentRow(steamid) {
  const d = state.pathDetail;
  if (!d || !d.frames || !d.frames.length) return null;
  const f = frameAt(d.frames, state.pathT || 0);
  if (!f) return null;
  const idx = state.players.findIndex((p) => p.steamid === steamid);
  const row = (f.rows || []).find((r) => r[0] === idx);
  if (!row || row.length < 10) return null;
  return { hp: row[3], alive: row[4], armor: row[6], money: row[7], weaponIdx: row[8], nades: row[9] };
}

function renderPlayerCards() {
  const mk = (host, teamTag) => {
    host.innerHTML = "";
    const hdr = document.createElement("div");
    const sideNowHdr = sideOfTeam(teamTag, state.pathRound || 1);
    hdr.className = `team-stat ${sideNowHdr.toLowerCase()}`;
    hdr.id = teamTag === "A" ? "teamTStat" : "teamCTStat";
    hdr.innerHTML = `<span class="side-tag">${sideNowHdr}</span>` +
      `<span class="js-team-k">K 0</span><span class="js-team-alive">存活 0</span>`;
    host.appendChild(hdr);

    state.players.filter((p) => (p.team || (p.side === "T" ? "A" : "B")) === teamTag).forEach((p) => {
      const color = playerColor(p);
      const card = document.createElement("div");
      const sideNow = sideOfTeam(teamTag, state.pathRound || 1);
      card.className = `pcard ${sideNow.toLowerCase()}` + (p.steamid === state.focusId ? " selected" : "");
      card.dataset.team = teamTag;
      card.dataset.steamid = p.steamid;
      card.style.setProperty("--pcolor", color);
      card.onclick = () => {
        state.focusId = p.steamid;
        state.viewMode = "single";
        syncViewUI();
        renderAll();
      };
      card.innerHTML = `
        <div class="pc-top">
          <span class="pc-avatar"><span class="av-mini"></span></span>
          <b class="pc-name">${p.name || "?"}</b>
          <span class="pc-adr">ADR <i class="js-adr">0.0</i></span>
          <span class="pc-kd">
            <svg class="ic" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6 0v3M6 9v3M0 6h3M9 6h3" stroke="currentColor" stroke-width="1.2"/></svg>
            <b class="js-k">0</b>
            <svg class="ic" viewBox="0 0 12 12"><path d="M6 1a3 3 0 0 1 3 3v2l1.4 1.6v1H1.6v-1L3 6V4a3 3 0 0 1 3-3zM4.6 9.2h2.8A1.6 1.6 0 0 1 6 10.8a1.6 1.6 0 0 1-1.4-1.6z" fill="currentColor"/></svg>
            <i class="js-d">0</i>
          </span>
          <span class="pc-money js-money">$0</span>
          <span class="pc-nades">
            <i class="nd smoke" data-n="1"></i><i class="nd flash" data-n="2"></i>
            <i class="nd fire" data-n="4"></i><i class="nd he" data-n="8"></i>
          </span>
        </div>
        <div class="pc-bot">
          <span class="pc-hp js-hp">100</span>
          <span class="pc-armor" title="护甲 / 头盔">
            <svg class="shield" viewBox="0 0 12 14"><path d="M6 .8 11 2.6v4.1c0 3-2.1 5.3-5 6.5-2.9-1.2-5-3.5-5-6.5V2.6z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>
            <i class="js-armor">0</i>
            <b class="js-helmet" hidden>+H</b>
          </span>
          <span class="pc-weapon">
            <img class="gun-img js-gun-img" alt="" hidden>
            <b class="gun-fallback js-gun-fb" hidden></b>
          </span>
          <span class="pc-deadmark">✕</span>
        </div>`;
      host.appendChild(card);
      const av = card.querySelector(".av-mini");
      if (av) mountAvatar(av, p);
    });
  };
  mk($("sideT"), "A");
  mk($("sideCT"), "B");
  updateDynamicStats(true);
}

/* ------------------------------------------------------------------ dynamic panel stats */
function computeDynamic(round, t) {
  const kills = state.replay.kills || [];
  const dmgEvents = state.replay.damageEvents || [];
  const roundsElapsed = Math.max(1, (round - 1) + (t > 0.05 ? 1 : 0));
  const out = new Map();
  const blank = () => ({ k: 0, d: 0, dmg: 0, dead: false });
  state.players.forEach((p) => out.set(p.steamid, blank()));

  kills.forEach((k) => {
    const done = k.round < round || (k.round === round && k.sec <= t + 0.001);
    if (!done) return;
    const a = out.get(k.attackerSteamid);
    if (a) a.k += 1;
    const v = out.get(k.victimSteamid);
    if (v) {
      v.d += 1;
      if (k.round === round && k.sec <= t + 0.001) v.dead = true;
    }
  });
  dmgEvents.forEach((e) => {
    const done = e.r < round || (e.r === round && e.s <= t + 0.001);
    if (!done) return;
    const row = out.get(e.p);
    if (row) row.dmg += e.d || 0;
  });
  out.forEach((row) => { row.adr = row.dmg / roundsElapsed; });
  if (!dmgEvents.length) {
    // old cached runs have no per-event damage: fall back to the match total ADR
    state.players.forEach((p) => {
      const row = out.get(p.steamid);
      if (row) row.adr = p.adr ?? 0;
    });
  }
  return out;
}

let _dynLast = 0;
function updateDynamicStats(force = false) {
  if (!state.replay || !state.players.length) return;
  const now = performance.now();
  if (!force && now - _dynLast < 90) return;
  _dynLast = now;
  const round = state.currentRound || state.pathRound || 1;
  const t = state.pathT || 0;
  const dyn = computeDynamic(round, t);
  document.querySelectorAll(".pcard").forEach((card) => {
    const row = dyn.get(card.dataset.steamid);
    if (!row) return;
    const setNum = (sel, val, digits = 0) => {
      const el = card.querySelector(sel);
      if (!el) return;
      const text = digits ? Number(val).toFixed(digits) : String(val);
      if (el.textContent !== text) {
        el.textContent = text;
        el.classList.remove("pop");
        void el.offsetWidth;
        el.classList.add("pop");
      }
    };
    setNum(".js-k", row.k);
    setNum(".js-d", row.d);
    setNum(".js-adr", row.adr, 1);
    const kastEl = card.querySelector(".js-kast");
    if (kastEl && kastEl.textContent === "0") {
      const p = state.bySteam.get(card.dataset.steamid);
      if (p) kastEl.textContent = String(Math.round(p.kast ?? 0));
    }
    // 只在本回合尚未结束时把阵亡者置灰（回合一结束全员阵亡，不该全灰）
    const dur = state.pathDetail?.duration || 0;
    const midRound = (state.pathT || 0) < dur - 0.6;
    // per-frame card data (hp / armor / money / weapon / grenades)
    const fr = currentRow(card.dataset.steamid);
    if (fr) {
      const hpEl = card.querySelector(".js-hp");
      if (hpEl) {
        hpEl.textContent = String(Math.max(0, fr.alive ? fr.hp : 0));
        hpEl.classList.toggle("low", fr.alive && fr.hp <= 25);
      }
      const armEl = card.querySelector(".js-armor");
      if (armEl) armEl.textContent = String(fr.armor || 0);
      const moneyEl = card.querySelector(".js-money");
      if (moneyEl) moneyEl.textContent = "$" + (fr.money || 0);
      const imgEl = card.querySelector(".js-gun-img");
      const fbEl = card.querySelector(".js-gun-fb");
      const wname = (state.replay.weaponTable || [])[(fr.weaponIdx || 1) - 1] || "";
      if (imgEl && imgEl.dataset.w !== wname) {
        imgEl.dataset.w = wname;
        const wl = String(wname).toLowerCase();
        if (wl.includes("taser") || wl.includes("zeus") || wl.startsWith("knife")) {
          imgEl.hidden = true;
          imgEl.removeAttribute("src");
          if (fbEl) {
            fbEl.textContent = wl.includes("taser") || wl.includes("zeus") ? "⚡" : "🔪";
            fbEl.hidden = false;
          }
          return;
        }
        const slug = WEAPON_ICON[wname] || WEAPON_ICON[Object.keys(WEAPON_ICON).find((k) => {
          const kn = cleanWeaponName(k), wc = cleanWeaponName(wname);
          return kn && wc && (kn === wc || kn.startsWith(wc) || wc.startsWith(kn));
        }) || ""];
        const shortName = (wname || "?").replace(/^weapon_/, "").slice(0, 6).toUpperCase();
        if (slug) {
          imgEl.onerror = () => {
            imgEl.hidden = true;
            if (fbEl) { fbEl.textContent = shortName; fbEl.hidden = false; }
          };
          imgEl.onload = () => {
            imgEl.hidden = false;
            if (fbEl) fbEl.hidden = true;
          };
          imgEl.alt = wname;
          imgEl.hidden = false;   // never stay invisible while loading
          if (fbEl) fbEl.hidden = true;
          imgEl.src = `/assets/weapons/${slug}.png`;
        } else {
          imgEl.hidden = true;
          imgEl.removeAttribute("src");
          if (fbEl) { fbEl.textContent = shortName; fbEl.hidden = false; }
        }
      }
      // helmet dot next to armor (bit 5 of the inventory mask)
      const helmetEl = card.querySelector(".js-helmet");
      if (helmetEl) helmetEl.hidden = !((fr.nades || 0) & 32);
      card.querySelectorAll(".pc-nades .nd").forEach((dot) => {
        const bit = +dot.dataset.n;
        dot.classList.toggle("spent", !((fr.nades || 0) & bit));
      });
      card.classList.toggle("off", !fr.alive);
    }
    card.classList.toggle("dead", !!row.dead && midRound);
    const deadEl = card.querySelector(".js-dead");
    if (deadEl) deadEl.hidden = !row.dead;
  });

  const agg = (teamTag) => {
    const ids = state.players.filter((p) => (p.team || (p.side === "T" ? "A" : "B")) === teamTag).map((p) => p.steamid);
    let k = 0, alive = 0;
    ids.forEach((sid) => {
      const r = dyn.get(sid);
      if (r) { k += r.k; alive += r.dead ? 0 : 1; }
    });
    return { k, alive };
  };
  const tAgg = agg("A"), cAgg = agg("B");
  const tStat = $("teamTStat"), cStat = $("teamCTStat");
  if (tStat) {
    const kEl = tStat.querySelector(".js-team-k"), aEl = tStat.querySelector(".js-team-alive");
    if (kEl) kEl.textContent = `K ${tAgg.k}`;
    if (aEl) aEl.textContent = `存活 ${tAgg.alive}`;
  }
  if (cStat) {
    const kEl = cStat.querySelector(".js-team-k"), aEl = cStat.querySelector(".js-team-alive");
    if (kEl) kEl.textContent = `K ${cAgg.k}`;
    if (aEl) aEl.textContent = `存活 ${cAgg.alive}`;
  }
}

/* ------------------------------------------------------------------ tabs */
$("tabs").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-tab]");
  if (!btn) return;
  state.tab = btn.dataset.tab;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b === btn));
  document.querySelectorAll(".panel").forEach((p) => { p.hidden = p.dataset.panel !== state.tab; });
  if (state.tab === "heatmap") drawHeatmap();
  if (state.tab === "radar") renderRadar();
  if (state.tab === "teach") renderSiteTeach();
  if (state.tab === "path") {
    // never reload / reset here: only redraw the frame the user was already on
    if (state.pathDetail && state.pathDetail.round === state.pathRound) {
      drawPath();
      updateDynamicStats(true);
      requestAnimationFrame(drawPath);
    } else {
      loadRoundDetail(state.pathRound);
    }
  }
});

/* ------------------------------------------------------------------ heatmap */
function fillSelectors() {
  const a = $("radarA"), b = $("radarB");
  state.players.forEach((p) => {
    for (const sel of [a, b]) {
      const o = document.createElement("option");
      o.value = p.steamid;
      o.textContent = `${p.side} · ${p.name}`;
      sel.appendChild(o);
    }
  });
  if (state.radarA) a.value = state.radarA;
  if (state.radarB) b.value = state.radarB;
}

function heatPass() {
  if (state.viewMode === "single") {
    const me = state.bySteam.get(state.focusId);
    return (p) => !!me && p.steamid === me.steamid;
  }
  if (state.viewMode === "team") return (p) => p.side === state.teamSide;
  return () => true;
}

function heatPoints() {
  const pass = heatPass();
  const pts = [];
  if (state.heatMode === "density") {
    (state.replay.positions || []).forEach((rp) => {
      rp.frames.forEach((f) => {
        f.rows.forEach((row) => {
          const p = state.players[row[0]];
          if (p && pass(p) && row[4]) pts.push([row[1], row[2]]);
        });
      });
    });
  } else {
    (state.replay.kills || []).forEach((k) => {
      const a = state.bySteam.get(k.attackerSteamid);
      const v = state.bySteam.get(k.victimSteamid);
      if (!((a && pass(a)) || (v && pass(v)))) return;
      if (state.heatMode === "fight") {
        if (k.apx && k.vpx) pts.push([(k.apx[0] + k.vpx[0]) / 2, (k.apx[1] + k.vpx[1]) / 2]);
      } else if (k.vpx) {
        pts.push(k.vpx);
      }
    });
  }
  return pts;
}

function drawHeatmap() {
  const cv = $("heatCanvas");
  const ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (radarReady) ctx.drawImage(radarImg, 0, 0, RADAR, RADAR);
  else {
    ctx.fillStyle = "#06090e";
    ctx.fillRect(0, 0, RADAR, RADAR);
    ctx.strokeStyle = "#16202c";
    for (let i = 1; i < 12; i++) {
      const p = (i * RADAR) / 12;
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, RADAR); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(RADAR, p); ctx.stroke();
    }
  }
  const pts = heatPoints();
  $("heatHint").textContent = `${pts.length} 个采样点 · ${state.heatMode === "density" ? "位置密度" : state.heatMode === "fight" ? "交火点" : "死亡点"}`;
  if (!pts.length) return;

  const G = 128;
  const grid = new Float32Array(G * G);
  let max = 0;
  pts.forEach(([x, y]) => {
    const gx = Math.floor((x / RADAR) * G), gy = Math.floor((y / RADAR) * G);
    if (gx < 0 || gy < 0 || gx >= G || gy >= G) return;
    grid[gy * G + gx] += 1;
    max = Math.max(max, grid[gy * G + gx]);
  });
  // blur 3x3 twice for a denser look
  for (let pass = 0; pass < 2; pass++) {
    const copy = grid.slice();
    for (let y = 1; y < G - 1; y++) {
      for (let x = 1; x < G - 1; x++) {
        let s = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += copy[(y + dy) * G + x + dx];
        grid[y * G + x] = s / 9;
      }
    }
  }
  const off = document.createElement("canvas");
  off.width = G; off.height = G;
  const octx = off.getContext("2d");
  const img = octx.createImageData(G, G);
  const peak = Math.max(0.15, max / 9);
  for (let i = 0; i < G * G; i++) {
    const v = Math.min(1, grid[i] / peak);
    const [r, g, b] = palette(v);
    img.data[i * 4] = r;
    img.data[i * 4 + 1] = g;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = Math.round(235 * Math.pow(v, 0.75));
  }
  octx.putImageData(img, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, 0, 0, RADAR, RADAR);
  ctx.restore();
  drawLandmarks(ctx);
}

function palette(v) {
  // transparent-blue-green-yellow-red ramp
  const stops = [[0, 30, 60, 160], [0.35, 30, 170, 160], [0.6, 220, 210, 60], [0.8, 240, 130, 40], [1, 235, 60, 50]];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [t0, r0, g0, b0] = stops[i - 1];
      const [t1, r1, g1, b1] = stops[i];
      const k = (v - t0) / Math.max(1e-6, t1 - t0);
      return [r0 + (r1 - r0) * k, g0 + (g1 - g0) * k, b0 + (b1 - b0) * k];
    }
  }
  return stops[stops.length - 1].slice(1);
}

function drawLandmarks(ctx) {
  const lm = state.replay?.radar?.landmarks || {};
  if (!state.replay) return;
  Object.entries(lm).forEach(([name, [x, y]]) => {
    ctx.fillStyle = "rgba(255,255,255,.62)";
    ctx.font = "700 22px Segoe UI";
    ctx.textAlign = "center";
    ctx.fillText(name === "bombA" ? "A" : "B", x, y);
  });
}

/* ---- global view switch: single / team / compare ---- */
function syncViewUI() {
  document.querySelectorAll("#viewSeg button").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === state.viewMode);
  });
  const teamSeg = $("teamSeg");
  if (teamSeg) teamSeg.hidden = state.viewMode !== "team";
  document.querySelectorAll("#teamSeg button").forEach((b) => {
    b.classList.toggle("active", b.dataset.team === state.teamSide);
  });
  document.querySelectorAll(".pcard").forEach((c) => {
    c.classList.toggle("selected", state.viewMode === "single" && c.dataset.steamid === state.focusId);
  });
  document.querySelectorAll("#pathViewSeg button").forEach((b) => {
    b.classList.toggle("active", b.dataset.pv === state.pathView);
  });
  const legend = $("nadeLegend");
  if (legend) legend.hidden = state.pathView === "trail";
}

function renderViewBar() {
  const el = $("viewBarText");
  if (!el) return;
  const round = state.currentRound || state.pathRound || 1;
  const t = state.pathT || 0;
  const dyn = computeDynamic(round, t);
  const sum = (side) => {
    const ids = state.players.filter((p) => p.side === side).map((p) => p.steamid);
    let k = 0, alive = 0;
    ids.forEach((sid) => {
      const row = dyn.get(sid);
      if (row) { k += row.k; alive += row.dead ? 0 : 1; }
    });
    return { k, alive };
  };
  const T = sum("T"), C = sum("CT");
  if (state.viewMode === "single") {
    const me = state.bySteam.get(state.focusId) || state.players[0];
    const row = me ? dyn.get(me.steamid) : null;
    el.innerHTML = me
      ? `<b style="color:${playerColor(me)}">${me.name}</b> · K <b>${row?.k ?? 0}</b> / D ${row?.d ?? 0} · ADR ${(row?.adr ?? 0).toFixed(1)}`
      : "未选中选手";
  } else if (state.viewMode === "team") {
    const b = state.teamSide === "T" ? T : C;
    el.innerHTML = `<span class="${state.teamSide === "T" ? "t" : "ct"}">${state.teamSide} 方</span> · ` +
      `本回合击杀 <b>${b.k}</b> · 存活 <b>${b.alive}</b>/5`;
  } else {
    el.innerHTML = `<span class="t">T 击杀 ${T.k}</span> vs <span class="ct">CT 击杀 ${C.k}</span> · ` +
      `存活 ${T.alive} vs ${C.alive}`;
  }
}

function renderAll() {
  syncViewUI();
  renderViewBar();
  renderPlayerCards();
  drawHeatmap();
  drawPath();
  renderLive();
}

document.querySelectorAll("#viewSeg button").forEach((b) => {
  b.onclick = () => {
    state.viewMode = b.dataset.view;
    if (state.viewMode === "single" && !state.focusId && state.players.length) {
      state.focusId = state.players[0].steamid;
    }
    renderAll();
  };
});
document.querySelectorAll("#teamSeg button").forEach((b) => {
  b.onclick = () => { state.teamSide = b.dataset.team; renderAll(); };
});
document.querySelectorAll("#pathViewSeg button").forEach((b) => {
  b.onclick = () => { state.pathView = b.dataset.pv; syncViewUI(); drawPath(); };
});
document.querySelectorAll("#mapModeSeg button").forEach((b) => {
  b.onclick = () => {
    const want = b.dataset.mm === "3d" ? "3d" : "2d";
    if (want === "3d" && !enter3D()) return;      // fallback keeps 2D
    state.mapMode = want;
    document.querySelectorAll("#mapModeSeg button").forEach((x) => x.classList.toggle("active", x === b));
    $("pathCanvas").hidden = want === "3d";
    $("threeCanvas").hidden = want !== "3d";
    if (want === "3d") update3D(); else drawPath();
  };
});

document.querySelectorAll("#teachSeg button").forEach((b) => {
  b.onclick = () => {
    state.teashSite = b.dataset.site === "B" ? "B" : "A";
    renderSiteTeach();
  };
});

let threeReady = false, threeInitTried = false;

function enter3D() {
  const cv = $("threeCanvas"), stage = document.querySelector(".path-stage");
  if (!cv || !stage) return false;
  if (threeReady) { RL3D.resize(); return true; }
  if (!window.RL3D) {
    toast("3D 引擎还在加载，稍后再试（或刷新页面）");
    return false;
  }
  if (threeInitTried && !threeReady) return false;
  threeInitTried = true;
  const radar = state.replay?.radar;
  if (!radar) { toast("该地图暂不支持雷达显示，3D 不可用"); return false; }
  const ok = window.RL3D.init({
    canvas: cv,
    container: stage,
    radarUrl: radar.image,
    landmarks: radar.landmarks || {},
  });
  if (!ok) { toast("WebGL 初始化失败，已回退 2D 视图"); return false; }
  threeReady = true;
  return true;
}

function update3D() {
  if (!threeReady || !window.RL3D) return;
  const d = state.pathDetail;
  if (!d || !d.frames?.length) return;
  const frames = d.frames;
  const idx = frames.findIndex((f) => f.sec > (state.pathT || 0));
  const cur = idx === -1 ? frames.length - 1 : Math.max(0, idx - 1);
  const f = frames[cur];
  const want = new Set(pathIndices());
  const players = [];
  f.rows.forEach((row) => {
    const pi = row[0];
    if (!want.has(pi)) return;
    const p = state.players[pi];
    if (!p) return;
    players.push({
      key: p.steamid, name: p.name, side: p.side, color: playerColor(p),
      x: row[1], y: row[2], yaw: row[5] || 0, alive: !!row[4], hp: row[3],
    });
  });
  // trails from round start to now
  const trails = {}, trailColors = {};
  want.forEach((pi) => {
    const p = state.players[pi];
    if (!p) return;
    const pts = [];
    for (let i = 0; i <= cur; i++) {
      const row = frames[i].rows.find((r) => r[0] === pi);
      if (!row || !row[4]) break;
      pts.push([row[1], row[2]]);
    }
    if (pts.length >= 2) {
      trails[p.steamid] = pts;
      trailColors[p.steamid] = state.killFocus && p.steamid === state.killFocus.killer ? "#37e0a0"
        : state.killFocus && p.steamid === state.killFocus.victim ? "#ff5252" : playerColor(p);
    }
  });
  const nades = (state.pathView === "trail" ? [] : visibleGrenades()).map((g) => ({
    key: `${d.round}-${g.type}-${g.sec}-${g.thrower}`,
    type: g.type, x: g.px[0], y: g.px[1],
    side: g.side, color: g.side === "CT" ? "#3498db" : "#f1c60f",
    phase: g.phase || 0,
  }));
  const kf = state.killFocus;
  window.RL3D.update({
    players, trails, trailColors, nades,
    killLine: kf && kf.apx && kf.vpx ? [kf.apx[0], kf.apx[1], kf.vpx[0], kf.vpx[1]] : null,
    focusKey: state.viewMode === "single" ? state.focusId : null,
  });
}
document.querySelectorAll("#heatMode button").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll("#heatMode button").forEach((x) => x.classList.toggle("active", x === b));
    state.heatMode = b.dataset.mode;
    drawHeatmap();
    renderViewBar();
  };
});

/* ------------------------------------------------------------------ economy */
const ecoKeys = ["num", "winner", "buyT", "buyCT", "eqT", "eqCT", "spendT", "spendCT", "effT", "effCT"];
const ecoLabel = { pistol: "手枪局", eco: "经济局", force: "强起", full: "满编" };
let ecoSort = { key: "num", asc: true };

function ecoRows() {
  return (state.replay.rounds || []).map((r) => ({
    num: r.num, winner: r.winner,
    buyT: r.T?.buy, buyCT: r.CT?.buy,
    eqT: r.T?.equipment ?? 0, eqCT: r.CT?.equipment ?? 0,
    spendT: r.T?.spend ?? 0, spendCT: r.CT?.spend ?? 0,
    effT: r.T?.efficiency ?? 0, effCT: r.CT?.efficiency ?? 0,
  }));
}

function renderEconomy() {
  const rows = ecoRows();
  const effs = rows.flatMap((r) => [r.effT, r.effCT]).filter((v) => v > 0);
  const avg = effs.reduce((a, b) => a + b, 0) / Math.max(1, effs.length);
  rows.sort((a, b) => {
    const k = ecoSort.key;
    const va = a[k], vb = b[k];
    const cmp = typeof va === "number" ? va - vb : String(va).localeCompare(String(vb));
    return ecoSort.asc ? cmp : -cmp;
  });
  const tb = $("ecoTable").querySelector("tbody");
  tb.innerHTML = "";
  rows.forEach((r) => {
    const tr = document.createElement("tr");
    const cell = (v, cls = "") => `<td class="${cls}">${v}</td>`;
    tr.innerHTML = [
      cell(r.num),
      `<td class="win-${r.winner}">${r.winner}</td>`,
      cell(ecoLabel[r.buyT] || r.buyT || "—"),
      cell(ecoLabel[r.buyCT] || r.buyCT || "—"),
      cell(money(r.eqT)), cell(money(r.eqCT)),
      cell(money(r.spendT)), cell(money(r.spendCT)),
      cell(r.effT.toFixed(1), r.effT < avg * 0.7 ? "low" : ""),
      cell(r.effCT.toFixed(1), r.effCT < avg * 0.7 ? "low" : ""),
    ].join("");
    tb.appendChild(tr);
  });
  const best = rows.reduce((a, b) => (b.effT + b.effCT > a.effT + a.effCT ? b : a), rows[0]);
  $("ecoHint").textContent = `全场平均效率 ${avg.toFixed(1)} · 第 ${best.num} 回合最高`;
  document.querySelectorAll("#ecoTable th").forEach((th) => {
    th.classList.toggle("sorted", th.dataset.k === ecoSort.key);
    th.classList.toggle("asc", th.dataset.k === ecoSort.key && ecoSort.asc);
  });
}

document.querySelectorAll("#ecoTable th").forEach((th) => {
  th.onclick = () => {
    const k = th.dataset.k;
    ecoSort = { key: k, asc: ecoSort.key === k ? !ecoSort.asc : typeof ecoRows()[0][k] === "number" };
    renderEconomy();
  };
});

/* ------------------------------------------------------------------ matrix */
function matrixData() {
  const t = state.players.filter((p) => p.side === "T");
  const ct = state.players.filter((p) => p.side === "CT");
  const cells = new Map();
  const key = (a, b) => `${a}|${b}`;
  (state.replay.kills || []).forEach((k) => {
    if (!k.attackerSteamid || !k.victimSteamid) return;
    const a = state.bySteam.get(k.attackerSteamid);
    const v = state.bySteam.get(k.victimSteamid);
    if (!a || !v || a.side === v.side) return;
    const tP = a.side === "T" ? a : v;
    const ctP = a.side === "T" ? v : a;
    const kk = key(tP.steamid, ctP.steamid);
    const cur = cells.get(kk) || { tWins: 0, ctWins: 0, list: [] };
    if (a.side === "T") cur.tWins++; else cur.ctWins++;
    cur.list.push(k);
    cells.set(kk, cur);
  });
  return { t, ct, cells, key };
}

function renderMatrix() {
  const { t, ct, cells, key } = matrixData();
  const host = $("matrix");
  host.innerHTML = "";
  host.appendChild(Object.assign(document.createElement("div"), { className: "mh", textContent: "T \\ CT" }));
  ct.forEach((p) => {
    const d = document.createElement("div");
    d.className = "mh ct";
    d.textContent = p.name;
    host.appendChild(d);
  });
  t.forEach((tp) => {
    const h = document.createElement("div");
    h.className = "mh t";
    h.textContent = tp.name;
    host.appendChild(h);
    ct.forEach((cp) => {
      const cell = cells.get(key(tp.steamid, cp.steamid));
      const div = document.createElement("div");
      if (!cell) {
        div.className = "cell none";
        div.textContent = "—";
      } else {
        const total = cell.tWins + cell.ctWins;
        const rate = total ? cell.tWins / total : 0;
        div.className = "cell";
        const hue = 210 - 210 * rate; // blue -> red
        div.style.background = `hsl(${hue} 70% ${Math.min(62, 34 + Math.abs(rate - 0.5) * 40)}%)`;
        div.textContent = `${Math.round(rate * 100)}%`;
        div.onclick = () => showCell(tp, cp, cell);
      }
      host.appendChild(div);
    });
  });
}

function showCell(tp, cp, cell) {
  const box = $("matrixDetail");
  const total = cell.tWins + cell.ctWins;
  const rate = total ? cell.tWins / total : 0;
  const items = cell.list.slice(-8).reverse().map((k) => {
    const who = k.attackerSide === "T" ? `${k.attacker} → ${k.victim}` : `${k.attacker} → ${k.victim}`;
    return `<li>R${k.round} ${k.sec.toFixed(0)}s ${who} <span class="muted">(${k.weapon || "?"}${k.headshot ? " · HS" : ""})</span></li>`;
  }).join("");
  box.innerHTML = `<h4>${tp.name} vs ${cp.name}</h4>
    <p>${tp.name} 赢下对枪 <b>${cell.tWins}</b> / ${total}（${Math.round(rate * 100)}%）</p>
    <ul>${items}</ul>`;
}

/* ------------------------------------------------------------------ radar chart */
const RADAR_AXES = [
  ["KPR", "kpr", 1.2], ["ADR", "adr", 110], ["KAST", "kast", 100],
  ["首杀率", "opening", 30], ["爆头率", "hs", 70], ["存活率", "survival", 60],
];

function normalizedRadar(p) {
  const vals = state.players.map((x) => x.metrics || {});
  return RADAR_AXES.map(([, key, max]) => {
    const all = vals.map((v) => v[key] ?? 0);
    const lo = Math.min(...all), hi = Math.max(...all);
    const v = (p.metrics || {})[key] ?? 0;
    const norm = hi - lo < 1e-6 ? 0.5 : (v - lo) / (hi - lo);
    return { key, value: v, norm: Math.max(0.06, norm), max };
  });
}

function drawRadarPoly(ctx, cx, cy, r, data, color, dashed) {
  ctx.beginPath();
  data.forEach((d, i) => {
    const ang = -Math.PI / 2 + (i * Math.PI * 2) / data.length;
    const rr = r * d.norm;
    const x = cx + Math.cos(ang) * rr, y = cy + Math.sin(ang) * rr;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fillStyle = color.replace(")", ", 0.18)").replace("rgb", "rgba");
  if (color.startsWith("#")) {
    ctx.fillStyle = `${color}2e`;
    ctx.strokeStyle = color;
  }
  ctx.setLineDash(dashed ? [6, 5] : []);
  ctx.lineWidth = 2;
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([]);
}

function renderRadar() {
  const a = state.bySteam.get($("radarA")?.value || state.radarA);
  const b = state.bySteam.get($("radarB")?.value || state.radarB);
  drawRadarChart(a, b);
}

function drawRadarChart(a, b) {
  const cv = $("radarCanvas");
  const ctx = cv.getContext("2d");
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#080d13";
  ctx.fillRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2 + 6, r = Math.min(W, H) * 0.33;
  const n = RADAR_AXES.length;

  for (let ring = 1; ring <= 4; ring++) {
    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI * 2) / n;
      const rr = (r * ring) / 4;
      const x = cx + Math.cos(ang) * rr, y = cy + Math.sin(ang) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = ring === 4 ? "#2a3a4d" : "#18242f";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.font = "600 12px Segoe UI";
  ctx.textAlign = "center";
  RADAR_AXES.forEach(([label], i) => {
    const ang = -Math.PI / 2 + (i * Math.PI * 2) / n;
    ctx.strokeStyle = "#1b2634";
    ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r); ctx.stroke();
    const lx = cx + Math.cos(ang) * (r + 22), ly = cy + Math.sin(ang) * (r + 22);
    ctx.fillStyle = "#8b9ab0";
    ctx.fillText(label, lx, ly + 4);
  });

  if (a) drawRadarPoly(ctx, cx, cy, r, normalizedRadar(a), "#37e5a4", false);
  if (b) drawRadarPoly(ctx, cx, cy, r, normalizedRadar(b), "#4ea1ff", true);

  // legend
  ctx.textAlign = "left";
  ctx.font = "600 12px Segoe UI";
  [[a, "#37e5a4", "solid"], [b, "#4ea1ff", "dashed"]].forEach(([p, color, style], i) => {
    if (!p) return;
    const y = 22 + i * 18;
    ctx.strokeStyle = color; ctx.lineWidth = 2;
    ctx.setLineDash(style === "dashed" ? [6, 5] : []);
    ctx.beginPath(); ctx.moveTo(16, y); ctx.lineTo(44, y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#c9d4e4";
    ctx.fillText(`${p.name} · ADR ${p.adr} · KAST ${p.kast}%`, 52, y + 4);
  });
}

$("radarA").onchange = () => { state.radarA = $("radarA").value; drawRadarChart(state.bySteam.get(state.radarA), state.bySteam.get(state.radarB)); };
$("radarB").onchange = () => { state.radarB = $("radarB").value; drawRadarChart(state.bySteam.get(state.radarA), state.bySteam.get(state.radarB)); };
$("radarExport").onclick = () => {
  const a = state.bySteam.get($("radarA").value), b = state.bySteam.get($("radarB").value);
  const cv = document.createElement("canvas");
  cv.width = 900; cv.height = 760;
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#080d13"; ctx.fillRect(0, 0, cv.width, cv.height);
  // re-draw at higher resolution by scaling the visible chart
  const src = $("radarCanvas");
  ctx.drawImage(src, 0, 0, src.width, src.height, 40, 50, 820, 620);
  ctx.fillStyle = "#e7edf6"; ctx.font = "700 22px Segoe UI";
  ctx.fillText(`CS2 选手雷达 · ${state.replay.map}`, 40, 34);
  ctx.font = "500 14px Segoe UI"; ctx.fillStyle = "#8b9ab0";
  ctx.fillText(`${a?.name || "-"} vs ${b?.name || "-"} · 六维按本场 10 人归一`, 40, 730);
  const link = document.createElement("a");
  link.download = `cs2-radar-${state.replay.map}-${a?.name || "a"}-vs-${b?.name || "b"}.png`;
  link.href = cv.toDataURL("image/png");
  link.click();
  toast("雷达图已导出 PNG");
};

/* ------------------------------------------------------------------ path playback */
function initPath() {
  const sel = $("pathRound");
  sel.innerHTML = "";
  (state.replay.rounds || []).forEach((r) => {
    const o = document.createElement("option");
    o.value = r.num;
    o.textContent = `第 ${r.num} 回合 · ${r.winner} 胜`;
    sel.appendChild(o);
  });
  sel.value = String(state.pathRound);
  sel.onchange = () => {
    state.pathRound = +sel.value;
    state.currentRound = state.pathRound;
    state.pathT = 0;
    loadRoundDetail(state.pathRound);
  };
  $("pathPlay").onclick = () => {
    if (state.pathPlaying) { stopPlaying(); return; }
    state.pathPlaying = true;
    $("pathPlay").textContent = "暂停";
    const dur = state.pathDetail?.duration || 0;
    const last = state.replay?.meta?.roundCount || state.pathRound;
    // only rewind when the whole match is already at its very end
    if (dur && state.pathT >= dur - 0.01) {
      if (state.pathRound < last) { state.pathT = 0; advanceRound(); return; }
      state.pathT = 0;
    }
    state.pathLast = 0;
    requestAnimationFrame(pathLoop);
  };
  $("pathSpeed").onchange = () => { state.pathSpeed = +$("pathSpeed").value; };
  const scrub = $("pathScrub");
  if (scrub) {
    scrub.oninput = () => {
      state.pathPlaying = false;
      $("pathPlay").textContent = "播放";
      state.killFocus = null;
      state.highlightEnd = null;
      state.pathT = Math.max(0, Math.min(+scrub.value, state.pathDetail?.duration || +scrub.value));
      drawPath();
      updateDynamicStats(true);
      scheduleLive();
    };
    scrub.onpointerdown = () => { scrub.dataset.dragging = "1"; };
    scrub.onpointerup = () => { delete scrub.dataset.dragging; };
  }
  loadRoundDetail(state.pathRound);
}

async function loadRoundDetail(n, { resetTime = true } = {}) {
  try {
    const changingRound = !state.pathDetail || state.pathDetail.round !== n;
    state.pathDetail = await api(`/api/replay/${state.boot.runId}/round/${n}`);
    if (state.pathRound !== n) state.killFocus = null;
    if (resetTime && changingRound) state.pathT = 0;
    state.pathRound = n;
    state.currentRound = n;
    const sel = $("pathRound");
    if (sel && sel.value !== String(n)) sel.value = String(n);
    renderGrenades();
    drawPath();
    updateDynamicStats(true);
    renderKillFeed();
    renderHighlights();
    renderLive();
    scheduleLive();
    $("pathHint").textContent = `第 ${n} 回合 · ${state.pathDetail.frames.length} 帧 · ${state.pathDetail.kills.length} 次击杀`;
  } catch (e) {
    toast(`回合数据加载失败：${e.message}`);
  }
}

function renderGrenades() {
  const host = $("grenadeList");
  if (!host) return;
  host.innerHTML = "";
  const active = visibleGrenades().slice().sort((a, b) => a.sec - b.sec);
  if (!active.length) {
    host.innerHTML = '<span class="muted">当前时刻没有生效中的道具（拖动时间轴查看）</span>';
    return;
  }
  active.forEach((g) => {
    const chip = document.createElement("span");
    chip.className = `chip ${g.type}`;
    chip.style.borderColor = g.color;
    const left = Math.max(0, Math.ceil(g.sec + g.life - state.pathT));
    chip.textContent = `${g.sec.toFixed(0)}s ${g.thrower || "?"} · ` +
      `${{ smoke: "烟", fire: "火", flash: "闪", he: "雷" }[g.type] || g.type} · 剩 ${left}s`;
    chip.onclick = () => {
      state.pathT = Math.max(0, Math.min(g.sec, state.pathDetail?.duration || g.sec));
      state.pathPlaying = false;
      $("pathPlay").textContent = "播放";
      const thrower = state.players.find((p) => p.name === g.thrower);
      if (thrower) { state.focusId = thrower.steamid; state.viewMode = "single"; }
      host.querySelectorAll(".chip.active").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      const card = [...document.querySelectorAll(".pcard")].find(
        (c) => c.querySelector(".pc-name")?.textContent === g.thrower);
      if (card) {
        card.classList.remove("flash");
        void card.offsetWidth;
        card.classList.add("flash");
        card.scrollIntoView({ block: "nearest" });
        setTimeout(() => card.classList.remove("flash"), 3400);
      }
      drawPath();
    };
    host.appendChild(chip);
  });
}

function pathLoop(ts) {
  if (!state.pathPlaying) return;
  state.pathRaf = requestAnimationFrame(pathLoop);
  const dt = state.pathLast ? (ts - state.pathLast) / 1000 : 0;
  state.pathLast = ts;
  const dur = state.pathDetail?.duration || 0;

  // a highlight replay stops 1.5s after the kill instead of running to the round end
  if (state.highlightEnd != null && state.pathT + dt * state.pathSpeed >= state.highlightEnd) {
    state.pathT = state.highlightEnd;
    stopPlaying();
    state.highlightEnd = null;
    toastCorner("高光片段播放结束");
    drawPath();
    return;
  }

  state.pathT += dt * state.pathSpeed;
  if (dur && state.pathT >= dur) {
    const last = state.replay?.meta?.roundCount || state.pathRound;
    if (state.pathRound < last) {
      state.pathT = 0;
      advanceRound();
      return;
    }
    state.pathT = dur;
    stopPlaying();
    toast("比赛回放结束", 3600);
    drawPath();
    return;
  }
  drawPath();
}


function toastCorner(msg) {
  let el = $("toastCorner");
  if (!el) {
    el = document.createElement("div");
    el.id = "toastCorner";
    el.className = "toast-corner-box";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastCorner._t);
  toastCorner._t = setTimeout(() => el.classList.remove("show"), 2200);
}

function stopPlaying() {
  state.pathPlaying = false;
  const btn = $("pathPlay");
  if (btn) btn.textContent = "播放";
  state.pathLast = 0;
}

async function advanceRound() {
  const next = (state.pathRound || 1) + 1;
  const last = state.replay?.meta?.roundCount || next;
  if (next > last) { stopPlaying(); toast("比赛回放结束", 3600); return; }
  await loadRoundDetail(next, { resetTime: true });
  // keep playing through the round boundary
  if (state.pathPlaying) {
    state.pathLast = 0;
    requestAnimationFrame(pathLoop);
  }
}

function frameAt(frames, t) {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].sec <= t) lo = mid; else hi = mid - 1;
  }
  return frames[lo];
}

/* ---------------- path layers: trails / grenades / kills ---------------- */
function pathIndices() {
  if (state.viewMode === "single") {
    const i = focusIndex();
    return i >= 0 ? [i] : [];
  }
  if (state.viewMode === "team") {
    return state.players.map((p, i) => (p.side === state.teamSide ? i : -1)).filter((i) => i >= 0);
  }
  return state.players.map((_, i) => i);
}

const NADE_LIFE = { smoke: 18, fire: 7, flash: 1.0, he: 1.0 };

function nadeLife(g) { return NADE_LIFE[g.type] != null ? NADE_LIFE[g.type] : 1.0; }

function visibleGrenades() {
  const d = state.pathDetail;
  if (!d) return [];
  const t = state.pathT || 0;
  const focusName = (state.bySteam.get(state.focusId) || {}).name;
  const teamNames = new Set(state.players.filter((p) => p.side === state.teamSide).map((p) => p.name));
  return (d.grenades || [])
    .filter((g) => {
      const life = nadeLife(g);
      return t >= g.sec - 0.001 && t <= g.sec + life + 0.001;
    })
    .map((g) => {
      const life = nadeLife(g);
      const pl = state.players.find((q) => q.name === g.thrower);
      let dim = false;
      if (state.viewMode === "single" && focusName) dim = g.thrower !== focusName;
      if (state.viewMode === "team") dim = !teamNames.has(g.thrower);
      return {
        ...g, life,
        age: Math.max(0, t - g.sec),
        phase: Math.min(1, Math.max(0, (t - g.sec) / Math.max(0.001, life))),
        dim,
        color: pl ? playerColor(pl) : "#9fb3c8",
      };
    });
}

/* cluster same-type grenades that land almost on top of each other */
function clusterGrenades(nades) {
  const groups = [];
  nades.forEach((g) => {
    if (!g.px) return;
    const hit = groups.find((grp) => grp.type === g.type &&
      Math.hypot(grp.cx - g.px[0], grp.cy - g.px[1]) < 22);
    if (hit) {
      hit.items.push(g);
      hit.cx = (hit.cx * (hit.items.length - 1) + g.px[0]) / hit.items.length;
      hit.cy = (hit.cy * (hit.items.length - 1) + g.px[1]) / hit.items.length;
    } else {
      groups.push({ type: g.type, cx: g.px[0], cy: g.px[1], items: [g] });
    }
  });
  groups.forEach((grp) => {
    grp.items.forEach((g, i) => {
      if (grp.items.length === 1) { g.ox = 0; g.oy = 0; return; }
      const ang = (Math.PI * 2 * i) / grp.items.length;
      g.ox = Math.cos(ang) * 3.5;
      g.oy = Math.sin(ang) * 3.5;
    });
  });
  return groups;
}

/* deterministic jagged fire polygon */
function firePath(ctx, x, y, r, seed) {
  const pts = 15;
  let s0 = 0;
  for (let i = 0; i < String(seed).length; i++) s0 = (s0 * 31 + String(seed).charCodeAt(i)) % 100000;
  const rnd = () => {
    s0 = (s0 * 1103515245 + 12345) % 2147483648;
    return s0 / 2147483648;
  };
  ctx.beginPath();
  for (let i = 0; i <= pts; i++) {
    const a = (Math.PI * 2 * i) / pts;
    const rr = r * (0.72 + rnd() * 0.42);
    const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function nadeSideColor(side) {
  return side === "CT"
    ? { fill: "rgba(52,152,219,0.40)", edge: "rgba(120,200,255,1)", glow: "rgba(52,152,219,0.9)", letter: "CT" }
    : { fill: "rgba(241,196,15,0.40)", edge: "rgba(255,224,102,1)", glow: "rgba(241,196,15,0.9)", letter: "T" };
}

function nadeSeed(g) {
  const x = Math.round((g.px && g.px[0]) || 0);
  const y = Math.round((g.px && g.px[1]) || 0);
  let seed = (x * 73856093) ^ (y * 19349663) ^ ((g.round || 0) * 83492791);
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

/* irregular blob outline used by fire layers */
function blobPath(ctx, x, y, r, rnd, points, jitter) {
  ctx.beginPath();
  for (let i = 0; i <= points; i++) {
    const a = (Math.PI * 2 * i) / points;
    const rr = r * (1 - jitter + rnd() * jitter * 2);
    const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawFactionLetter(ctx, x, y, text, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `900 ${text === "CT" ? 15 : 17}px "Segoe UI", "Arial Black", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(0,0,0,0.85)";
  ctx.strokeText(text, x, y + 1);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(text, x, y + 1);
  ctx.restore();
}

function drawSmoke(ctx, g, x, y, R, alpha, many) {
  const col = nadeSideColor(g.side);
  const rnd = nadeSeed(g);
  // soft glow halo so the cloud reads on a dark radar
  const halo = ctx.createRadialGradient(x, y, R * 0.2, x, y, R * 1.25);
  halo.addColorStop(0, col.glow.replace("0.9", "0.5"));
  halo.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalAlpha = alpha * 0.9;
  ctx.fillStyle = halo;
  ctx.beginPath(); ctx.arc(x, y, R * 1.25, 0, Math.PI * 2); ctx.fill();

  // fluffy cloud: several offset puffs, then a bright core
  for (let i = 0; i < 7; i++) {
    const ang = rnd() * Math.PI * 2;
    const dist = R * (0.18 + rnd() * 0.42);
    const pr = R * (0.42 + rnd() * 0.28);
    const px = x + Math.cos(ang) * dist, py = y + Math.sin(ang) * dist;
    const grad = ctx.createRadialGradient(px, py, pr * 0.1, px, py, pr);
    grad.addColorStop(0, col.fill.replace(/0\.4\)$/, "0.62)"));
    grad.addColorStop(0.65, col.fill);
    grad.addColorStop(1, col.fill.replace(/0\.4\)$/, "0.06)"));
    ctx.globalAlpha = alpha;
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = alpha * 0.55;
  ctx.fillStyle = col.fill.replace(/0\.4\)$/, "0.30)");
  ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.fill();

  // bright boundary
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = col.edge;
  ctx.lineWidth = many ? 3.6 : 2.8;
  ctx.beginPath(); ctx.arc(x, y, R - 1, 0, Math.PI * 2); ctx.stroke();
  if (many) {
    ctx.globalAlpha = alpha * 0.75;
    ctx.lineWidth = 1.3;
    ctx.beginPath(); ctx.arc(x, y, R - 6, 0, Math.PI * 2); ctx.stroke();
  }
  drawFactionLetter(ctx, x, y, col.letter, alpha);
  ctx.globalAlpha = 1;
}

function drawFire(ctx, g, x, y, R, alpha) {
  const col = nadeSideColor(g.side);
  const rnd = nadeSeed(g);
  const grow = 0.75 + 0.25 * (g.phase || 0);
  const outer = R * grow;

  ctx.save();
  ctx.shadowBlur = 15;
  ctx.shadowColor = "rgba(255,69,0,0.8)";

  // 1) base heat spread (dark red/orange, irregular)
  ctx.globalAlpha = alpha * 0.55;
  ctx.fillStyle = "rgba(255,69,0,0.30)";
  blobPath(ctx, x, y, outer, rnd, 16, 0.22);
  ctx.fill();

  // 2) burning body (bright orange, several smaller blobs)
  ctx.globalAlpha = alpha * 0.72;
  for (let i = 0; i < 4; i++) {
    const ang = rnd() * Math.PI * 2;
    const d = outer * (0.10 + rnd() * 0.32);
    const rr = outer * (0.42 + rnd() * 0.28);
    ctx.fillStyle = "rgba(255,165,0,0.60)";
    blobPath(ctx, x + Math.cos(ang) * d, y + Math.sin(ang) * d, rr, rnd, 11, 0.26);
    ctx.fill();
  }

  // 3) hot core + flame spikes (yellow)
  ctx.globalAlpha = alpha * 0.9;
  ctx.fillStyle = "rgba(255,255,0,0.80)";
  for (let i = 0; i < 6; i++) {
    const ang = rnd() * Math.PI * 2;
    const d = outer * (0.15 + rnd() * 0.45);
    const r0 = outer * (0.06 + rnd() * 0.07);
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(ang) * d, y + Math.sin(ang) * d - r0 * 1.8);
    ctx.lineTo(x + Math.cos(ang) * d - r0, y + Math.sin(ang) * d + r0);
    ctx.lineTo(x + Math.cos(ang) * d + r0, y + Math.sin(ang) * d + r0);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = alpha;
  const core = ctx.createRadialGradient(x, y, 2, x, y, outer * 0.55);
  core.addColorStop(0, "rgba(255,255,170,0.85)");
  core.addColorStop(0.5, "rgba(255,170,40,0.45)");
  core.addColorStop(1, "rgba(255,90,0,0)");
  ctx.fillStyle = core;
  ctx.beginPath(); ctx.arc(x, y, outer * 0.55, 0, Math.PI * 2); ctx.fill();

  ctx.restore();

  // faction edge: T = dashed yellow, CT = dashed blue
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.setLineDash([6, 5]);
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = col.edge;
  blobPath(ctx, x, y, outer, nadeSeed(g), 16, 0.22);
  ctx.stroke();
  ctx.restore();

  drawFactionLetter(ctx, x, y, col.letter, alpha);
  ctx.globalAlpha = 1;
}

function drawNadeLayer(ctx, nades) {
  const scale = nadeScale();
  const R_SMOKE = Math.max(26, 144 / scale);   // 288 units diameter
  const R_FIRE = Math.max(26, 150 / scale);    // ~300 units diameter
  const groups = clusterGrenades(nades);

  groups.forEach((grp) => {
    grp.items.forEach((g) => {
      if (!g.px || !Array.isArray(g.px)) return;
      const x = g.px[0] + (g.ox || 0), y = g.px[1] + (g.oy || 0);
      const alpha = g.dim ? 0.35 : 1;
      const many = grp.items.length > 1;
      if (g.type === "smoke") drawSmoke(ctx, g, x, y, R_SMOKE, alpha, many);
      else if (g.type === "fire") drawFire(ctx, g, x, y, R_FIRE, alpha);
      else {
        // flash / he: expanding ring + glow
        const rr = 10 + 46 * (g.phase || 0);
        const fade = 1 - (g.phase || 0);
        ctx.globalAlpha = alpha * fade;
        ctx.strokeStyle = "#ffe066";
        ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(x, y, rr, 0, Math.PI * 2); ctx.stroke();
        const glow = ctx.createRadialGradient(x, y, 2, x, y, 20);
        glow.addColorStop(0, "rgba(255,214,10,0.8)");
        glow.addColorStop(1, "rgba(255,214,10,0)");
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(x, y, 20, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#ffe066";
        ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
      }
    });

    if (grp.items.length > 1) {
      const x = grp.cx, y = grp.cy;
      ctx.globalAlpha = 1;
      ctx.fillStyle = "rgba(6,10,15,0.85)";
      ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.3;
      ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "800 11px Segoe UI";
      ctx.textAlign = "center";
      ctx.fillText("x" + grp.items.length, x, y + 4);
    }
  });
  ctx.globalAlpha = 1;
}

function drawArrow(ctx, x1, y1, x2, y2, color) {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const len = 9;
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(mx + Math.cos(ang) * len, my + Math.sin(ang) * len);
  ctx.lineTo(mx + Math.cos(ang + 2.5) * len, my + Math.sin(ang + 2.5) * len);
  ctx.lineTo(mx + Math.cos(ang - 2.5) * len, my + Math.sin(ang - 2.5) * len);
  ctx.closePath();
  ctx.fill();
}

function drawTrailLayer(ctx, frames, idx, targets) {
  const tset = new Set(targets);
  state.players.forEach((pl, pi) => {
    let color = playerColor(pl);
    const focused = tset.has(pi);
    if (state.killFocus && pl.steamid === state.killFocus.killer) color = "#37e0a0";
    else if (state.killFocus && pl.steamid === state.killFocus.victim) color = "#ff5252";
    const pts = [];
    for (let i = 0; i <= idx; i++) {
      const row = frames[i].rows.find((r) => r[0] === pi);
      if (!row) continue;
      if (!row[4]) break;
      pts.push([row[1], row[2]]);
    }
    const kf = state.killFocus;
    const isKiller = kf && pl.steamid === kf.killer;
    const isVictim = kf && pl.steamid === kf.victim;
    if (kf && !isKiller && !isVictim) {
      const row = frames[idx] && frames[idx].rows.find((r) => r[0] === pi);
      if (row && row[4]) {
        ctx.globalAlpha = 0.10;
        ctx.fillStyle = "#7f8ea3";
        ctx.beginPath(); ctx.arc(row[1], row[2], 4, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
      }
      return;
    }
    if (!focused) {
      // keep only a faint current-position dot for the others
      const row = frames[idx] && frames[idx].rows.find((r) => r[0] === pi);
      if (row && row[4]) {
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(row[1], row[2], 5, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
      }
      return;
    }
    if (pts.length < 2) return;
    // full historical path (semi transparent)
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.38;
    ctx.lineWidth = 3;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    // last ~3 s highlighted
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 3.4;
    const tail = pts.slice(Math.max(0, pts.length - 6));
    ctx.beginPath();
    tail.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    ctx.globalAlpha = 1;

    // direction arrows every ~70px of path length
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
      const seg = Math.hypot(dx, dy);
      acc += seg;
      if (acc >= 70 && i > 1) { drawArrow(ctx, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], color); acc = 0; }
    }

    // death marker (red X) if this player died this round before/at current time
    const death = (state.pathDetail.kills || []).find((k) => k.victimSteamid === pl.steamid);
    const deadNow = death && death.sec <= state.pathT + 0.001;
    if (deadNow && death.vpx) {
      const [dx, dy] = death.vpx;
      ctx.strokeStyle = "#ff6b5e"; ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(dx - 8, dy - 8); ctx.lineTo(dx + 8, dy + 8);
      ctx.moveTo(dx + 8, dy - 8); ctx.lineTo(dx - 8, dy + 8); ctx.stroke();
      return;
    }
    // current position + facing arrow (yaw comes from the frame row)
    const cur = pts[pts.length - 1];
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(cur[0], cur[1], 7, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,.65)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cur[0], cur[1], 9.5, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "rgba(0,0,0,.75)"; ctx.font = "700 10px Segoe UI"; ctx.textAlign = "center";
    ctx.fillText(pl.name.slice(0, 4), cur[0], cur[1] + 3);
  });
}


function pathStats() {
  const d = state.pathDetail;
  if (!d) return { trails: 0, nades: 0 };
  const targets = state.pathView === "nade" ? [] : pathIndices();
  const nades = state.pathView === "trail" ? [] : visibleGrenades();
  return { trails: targets.length, nades: nades.length, view: state.pathView, mode: state.viewMode };
}

function drawPath() {
  if (!state.replay) return;              // boot can call this before replay.json is loaded
  const cv = $("pathCanvas");
  const ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.save();
  const z = state.pathZoom || 1;
  if (z !== 1 || state.pathPanX || state.pathPanY) {
    ctx.translate(cv.width / 2 + state.pathPanX, cv.height / 2 + state.pathPanY);
    ctx.scale(z, z);
    ctx.translate(-cv.width / 2, -cv.height / 2);
  }
  // 3D mode draws through Three.js, not on this canvas
  if (state.mapMode === "3d") { update3D(); return; }
  if (radarReady) ctx.drawImage(radarImg, 0, 0, RADAR, RADAR);
  else { ctx.fillStyle = "#06090e"; ctx.fillRect(0, 0, RADAR, RADAR); }
  drawLandmarks(ctx);
  const d = state.pathDetail;
  if (!d || !d.frames?.length) { ctx.restore(); return; }
  const frames = d.frames;
  const cur = frameAt(frames, state.pathT);
  const idx = frames.indexOf(cur);
  state.currentFrameIndex = idx;

  // order: base map -> nade coverage -> trails -> player dots/death X -> kill lines
  if (state.pathView !== "trail") {
    drawNadeLayer(ctx, visibleGrenades());
  }
  if (state.pathView !== "nade") {
    drawTrailLayer(ctx, frames, idx, pathIndices());
  }
  if (state.killFocus && state.killFocus.apx && state.killFocus.vpx &&
      (state.pathT || 0) >= (state.killFocus.sec - 0.1)) {
    const [ax, ay] = state.killFocus.apx, [bx, by] = state.killFocus.vpx;
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.lineWidth = 2.5;
    ctx.setLineDash([7, 5]);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#37e0a0";
    ctx.beginPath(); ctx.arc(ax, ay, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#ff5252";
    ctx.beginPath(); ctx.arc(bx, by, 5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  // special kills (taser / knife): halo at the victim + styled kill line
  (d.kills || []).forEach((k) => {
    const kind = k.kind || killKind(k);
    if (kind === "gun" || !k.vpx || k.sec > state.pathT + 0.001) return;
    const age = Math.max(0, state.pathT - k.sec);
    const fade = Math.max(0.25, 1 - age / 25);
    const [x, y] = k.vpx;
    if (kind === "taser") {
      ctx.globalAlpha = fade;
      ctx.strokeStyle = "#ffd60a"; ctx.lineWidth = 2;
      for (let ring = 0; ring < 2; ring++) {
        ctx.beginPath(); ctx.arc(x, y, 16 + ring * 9, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const a = (Math.PI / 2) * i + 0.5;
        ctx.moveTo(x + Math.cos(a) * 10, y + Math.sin(a) * 10);
        ctx.lineTo(x + Math.cos(a) * 26, y + Math.sin(a) * 26);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      ctx.globalAlpha = fade;
      ctx.strokeStyle = "#ff3b30"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, y, 22, -0.9, 0.9); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, 22, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
      ctx.globalAlpha = 1;
    }
  });
  if (state.pathView === "all") {
    (d.kills || []).forEach((k) => {
      const age = state.pathT - k.sec;
      if (age < 0 || age > 1.2 || !k.apx || !k.vpx) return;
      const kind = k.kind || killKind(k);
      if (kind === "taser") {
        // zig-zag lightning
        ctx.strokeStyle = `rgba(255,214,10,${1 - age / 1.2})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        const [x1, y1] = k.apx, [x2, y2] = k.vpx;
        const segs = 5;
        for (let i = 0; i <= segs; i++) {
          const p = i / segs;
          const bx = x1 + (x2 - x1) * p, by = y1 + (y2 - y1) * p;
          const off = i === 0 || i === segs ? 0 : (i % 2 ? 7 : -7);
          const nx = -(y2 - y1), ny = x2 - x1;
          const len = Math.hypot(nx, ny) || 1;
          const px = bx + (nx / len) * off, py = by + (ny / len) * off;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
      } else if (kind === "knife") {
        const [x1, y1] = k.apx, [x2, y2] = k.vpx;
        const mx = x1 + (x2 - x1) * 0.6, my = y1 + (y2 - y1) * 0.6;
        ctx.strokeStyle = `rgba(255,59,48,${1 - age / 1.2})`;
        ctx.lineWidth = 4.5;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(mx, my); ctx.stroke();
      } else {
        ctx.strokeStyle = `rgba(226,86,77,${1 - age / 1.2})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(k.apx[0], k.apx[1]); ctx.lineTo(k.vpx[0], k.vpx[1]); ctx.stroke();
      }
    });
  }
  (d.plants || []).forEach((pl) => {
    if (!pl.px) return;
    ctx.fillStyle = "#ffb020";
    ctx.fillRect(pl.px[0] - 9, pl.px[1] - 9, 18, 18);
  });

  ctx.restore();
  const st = pathStats();
  $("pathHint").textContent = `第 ${d.round} 回合 · ${state.pathT.toFixed(1)}s / ${d.duration}s · ` +
    `${st.trails} 条路线 · ${st.nades} 个道具`;
  const pin = $("coachPinned");
  if (pin) pin.textContent = `R${d.round} · ${state.pathT.toFixed(1)}s · 帧 ${state.currentFrameIndex}`;
  const scrub = $("pathScrub"), clockEl = $("pathClock");
  if (scrub) {
    scrub.max = String(d.duration || 0);
    if (!scrub.dataset.dragging) scrub.value = String(state.pathT);
  }
  if (clockEl) clockEl.textContent = `${state.pathT.toFixed(1)}s`;
  updateDynamicStats();
  renderScoreboard();
  renderMapNotice();
  renderHighlights();
  renderKillFeed();
  renderWeaponFate();
  renderSpecialTitles();
  renderDebugBar();
  renderViewBar();
  renderGrenades();
  scheduleLive();
}




/* ---------------- auto highlight rounds (pure replay.json, no new deps) ---------------- */
function computeHighlights() {
  const r = state.replay;
  if (!r || !r.rounds) return [];
  const kills = r.kills || [];
  const byRound = new Map();
  kills.forEach((k) => {
    if (!byRound.has(k.round)) byRound.set(k.round, []);
    byRound.get(k.round).push(k);
  });
  const avgEff = (() => {
    const vals = r.rounds.map((rd) => Math.max(rd.T?.efficiency || 0, rd.CT?.efficiency || 0)).filter(Boolean);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  })();

  const out = [];
  r.rounds.forEach((rd) => {
    const ks = (byRound.get(rd.num) || []).slice().sort((a, b) => a.sec - b.sec);
    if (!ks.length) return;
    const reasons = [];
    let score = 0;
    let jumpSec = ks[0].sec;

    // 1) clutch: last man standing wins
    const alive = { T: 5, CT: 5 };
    const clutch = {};
    ks.forEach((k) => {
      const vs = (k.victimSide || "").toUpperCase();
      if (vs === "T" || vs === "CT") alive[vs] = Math.max(0, alive[vs] - 1);
      const tLeft = alive.T, cLeft = alive.CT;
      if (tLeft === 1 && cLeft >= 2 && !clutch.T) clutch.T = { side: "T", at: k.sec, vs: cLeft };
      if (cLeft === 1 && tLeft >= 2 && !clutch.CT) clutch.CT = { side: "CT", at: k.sec, vs: tLeft };
    });
    const wonTeam = rd.winTeam;
    const winnerSide = wonTeam === (r.meta?.sideTeam?.T || "A") ? "T" : "CT";
    if (clutch[winnerSide]) {
      const c = clutch[winnerSide];
      reasons.push(`1v${c.vs} 残局获胜`);      // never claim a "comeback" kill count
      score += 40 + c.vs * 5;
      jumpSec = c.at;
    }

    // 2) taser / knife kills
    const special = ks.filter((k) => killKind(k) !== "gun");
    if (special.length) {
      reasons.push(special.some((k) => killKind(k) === "taser") ? "⚡ 电击击杀" : "🔪 刀杀");
      score += 45;
      jumpSec = special[0].sec;
    }

    // 3) 3K+
    const perAtt = {};
    ks.forEach((k) => { if (k.attackerSteamid) perAtt[k.attackerSteamid] = (perAtt[k.attackerSteamid] || 0) + 1; });
    const best = Object.entries(perAtt).sort((a, b) => b[1] - a[1])[0];
    const clutchSize = clutch[winnerSide] ? clutch[winnerSide].vs : 6;
    // inside a clutch the 1vX wording already tells the story; only add K when it matches
    const showK = best && best[1] >= 3 && (!clutch[winnerSide] || best[1] >= clutchSize);
    if (showK) {
      reasons.push(`${best[1]}K 单回合`);
      score += 20 + best[1] * 8;
      const firstKill = ks.find((k) => k.attackerSteamid === best[0]);
      if (firstKill) jumpSec = firstKill.sec;
    }

    // 4) economy comeback (cheap buy beats rich buy)
    const win = winnerSide === "T" ? rd.T : rd.CT;
    const lose = winnerSide === "T" ? rd.CT : rd.T;
    if (win && lose && lose.equipmentAvg > 0 && win.equipmentAvg < lose.equipmentAvg * 0.62) {
      reasons.push(`经济翻盘 $${Math.round(win.equipmentAvg)} vs $${Math.round(lose.equipmentAvg)}`);
      score += 25;
    }

    // 5) abnormal efficiency round
    const eff = Math.max(rd.T?.efficiency || 0, rd.CT?.efficiency || 0);
    if (avgEff && eff > avgEff * 2.1 && eff > 600) {
      reasons.push(`效率异常 ${Math.round(eff)}`);
      score += 12;
    }

    if (reasons.length) {
      out.push({ round: rd.num, score, reasons, sec: jumpSec, kills: ks });
    }
  });

  out.sort((a, b) => b.score - a.score || a.round - b.round);
  return out.slice(0, 5);
}

function renderHighlights() {
  const wrap = $("highlightWrap"), host = $("highlightList");
  if (!wrap || !host) return;
  if (!state.highlights) state.highlights = computeHighlights();
  const list = state.highlights;
  wrap.hidden = !list.length;
  const hint = $("highlightHint");
  if (hint) hint.textContent = list.length ? `${list.length} 个` : "";
  host.innerHTML = "";
  list.forEach((h) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "hl-row" + (state.activeHighlight === h.round ? " active" : "");
    row.innerHTML = `<b>R${h.round}</b><span class="hl-reasons">${h.reasons.slice(0, 3).join(" · ")}</span>` +
      `<span class="hl-go">${h.sec.toFixed(0)}s ›</span>`;
    row.onclick = () => {
      host.querySelectorAll(".hl-row").forEach((x) => x.classList.toggle("active", x === row));
      state.activeHighlight = h.round;
      RL.gotoRound(h.round);
      setTimeout(() => {
        const k = h.kills.find((x) => Math.abs(x.sec - h.sec) < 0.6) || h.kills[0];
        state.pathT = Math.max(0, (k ? k.sec : h.sec) - 0.05);
        state.killFocus = k ? { killer: k.attackerSteamid, victim: k.victimSteamid, sec: k.sec, apx: k.apx, vpx: k.vpx } : null;
        state.highlightEnd = (state.pathT || 0) + 1.5;
        state.pathPlaying = true;
        const btn = $("pathPlay");
        if (btn) btn.textContent = "暂停";
        state.pathLast = 0;
        requestAnimationFrame(pathLoop);
        drawPath();
      }, 700);
    };
    host.appendChild(row);
  });
}

/* ---------------- kill feed with weapon provenance ("查枪籍") ---------------- */
const KILL_WEAPON_LABEL = {
  ak47: "AK-47", m4a1: "M4A4", m4a1_silencer: "M4A1-S", awp: "AWP", ssg08: "SSG 08",
  galilar: "加利尔 AR", galil: "加利尔 AR", famas: "FAMAS", aug: "AUG", sg556: "SG 553", g3sg1: "G3SG1",
  scar20: "SCAR-20", mac10: "MAC-10", mp9: "MP9", mp7: "MP7", mp5sd: "MP5-SD",
  ump45: "UMP-45", p90: "P90", bizon: "PP-Bizon", glock: "Glock-18", usp_silencer: "USP-S",
  hkp2000: "P2000", p250: "P250", fiveseven: "Five-SeveN", tec9: "Tec-9",
  deagle: "Desert Eagle", elite: "Dual Berettas", revolver: "R8 Revolver", cz75a: "CZ75-Auto",
  nova: "Nova", xm1014: "XM1014", mag7: "MAG-7", sawedoff: "Sawed-Off", m249: "M249",
  negev: "Negev", hegrenade: "手雷", inferno: "燃烧弹", molotov: "燃烧弹",
  flashbang: "闪光弹", smokegrenade: "烟雾弹", knife: "刀", knife_t: "刀",
  taser: "电击枪", zeus: "电击枪", knife_m9_bayonet: "M9 刺刀", knife_butterfly: "蝴蝶刀",
  knife_karambit: "爪子刀", knife_bayonet: "刺刀",
};

/* defensive weapon-name cleanup: old caches may carry engine suffixes (galilar_vip) */
function cleanWeaponName(name) {
  let key = String(name || "").trim().toLowerCase().replace(/^weapon_/, "");
  if (!key) return "";
  if (KILL_WEAPON_LABEL[key] || WEAPON_ICON[name]) return key;
  const stripped = key.replace(/_(vip|alt|lastshot|off|on|secondary|primary|prefab|bonus|silenced?|custom)\w*$/, "");
  return stripped || key;
}

function gunLabel(w) {
  const raw = String(w || "");
  for (const candidate of [cleanWeaponName(raw), cleanWeaponName(raw).replace(/^galilar$/, "galilar")]) {
    const hit = KILL_WEAPON_LABEL[candidate];
    if (hit) return hit;
  }
  const pretty = cleanWeaponName(raw).replace(/[_-]+/g, " ").trim();
  return pretty ? pretty.charAt(0).toUpperCase() + pretty.slice(1) : "未知武器";
}



function killKind(k) {
  const w = String(k?.weapon || "").toLowerCase();
  if (w.includes("taser") || w.includes("zeus")) return "taser";
  if (w.startsWith("knife") || w.includes("bayonet") || w.includes("butterfly") || w.includes("karambit")) return "knife";
  return "gun";
}

function specialIcon(kind) {
  return kind === "taser" ? "⚡" : kind === "knife" ? "🔪" : "";
}

function renderKillFeed() {
  const host = $("killFeed");
  if (!host) return;
  const round = state.pathRound || state.currentRound || 1;
  const t = state.pathT || 0;
  const kills = (state.replay.kills || [])
    .filter((k) => k.round === round && k.sec <= t + 0.001)
    .sort((a, b) => a.sec - b.sec)
    .slice(-14);
  host.innerHTML = "";
  const hint = $("killFeedHint");
  if (hint) hint.textContent = kills.length ? `${kills.length} 条` : "";
  if (!kills.length) {
    host.innerHTML = '<div class="kf-empty">这一时刻还没有击杀</div>';
    return;
  }
  kills.forEach((k) => {
    const row = document.createElement("button");
    row.type = "button";
    const side = (k.attackerSide || "").toLowerCase();
    const kind = k.kind || killKind(k);
    row.className = "kf-row" + (side === "t" ? " side-t" : side === "ct" ? " side-ct" : "") +
      (kind === "taser" ? " kf-taser" : kind === "knife" ? " kf-knife" : "") +
      (k.originPlayer ? " pickup" : "") +
      (state.killFocus && state.killFocus.sec === k.sec && state.killFocus.killer === k.attackerSteamid ? " active" : "");
    const gun = gunLabel(k.weapon);
    const ic = specialIcon(kind);
    row.innerHTML =
      (ic ? `<span class="kf-ic">${ic}</span>` : "") +
      `<span class="kf-who">${k.attacker || "?"}</span>` +
      `<span class="kf-gun">${gun}</span>` +
      `<span class="kf-arrow">›</span>` +
      `<span class="kf-victim">${k.victim || "?"}</span>` +
      `<span class="kf-time">${k.sec.toFixed(0)}s</span>`;
    row.onclick = () => {
      state.pathPlaying = false;
      const btn = $("pathPlay");
      if (btn) btn.textContent = "播放";
      state.pathT = Math.max(0, k.sec - 0.05);
      state.killFocus = {
        killer: k.attackerSteamid, victim: k.victimSteamid,
        sec: k.sec, apx: k.apx, vpx: k.vpx,
      };
      drawPath();
      renderKillFeed();
    };
    host.appendChild(row);
  });
  host.scrollTop = host.scrollHeight;   // newest at the bottom, like in-game
}

function renderSpecialTitles() {
  const host = $("specialTitles");
  if (!host) return;
  const titles = state.replay.meta?.specialStats?.titles || [];
  if (!titles.length) { host.hidden = true; host.innerHTML = ""; return; }
  host.hidden = false;
  host.innerHTML = titles.map((t) =>
    `<span class="title-chip"><b>${t.title}</b> ${t.name} <i>${t.count}次</i></span>`).join("");
}

function renderWeaponFate() {
  const host = $("weaponFate"), title = $("weaponFateTitle");
  if (!host) return;
  const chains = state.replay.meta?.weaponChains || [];
  if (!chains.length) { if (title) title.hidden = true; host.hidden = true; return; }
  if (title) title.hidden = false;
  host.hidden = false;
  const total = state.replay.meta?.weaponPickupKills || 0;
  host.innerHTML =
    `<div>本场共 <b>${total}</b> 次「捡枪击杀」，最离谱的链路：</div>` +
    chains.map((c) =>
      `<div><b>${gunLabel(c.weapon)}</b>：${c.from} 的枪被 ${c.to} 捡走，用出 <b>${c.kills}</b> 杀</div>`
    ).join("");
}

/* ---------------- debug overlay: proves cards follow the timeline ---------------- */
function renderDebugBar() {
  const on = new URLSearchParams(location.search).get("debug") === "1" ||
             localStorage.getItem("rlDebug") === "1";
  if (!on) return;
  let el = $("rlDebug");
  if (!el) {
    el = document.createElement("div");
    el.id = "rlDebug";
    el.className = "rl-debug";
    document.body.appendChild(el);
  }
  const round = state.currentRound || state.pathRound || 1;
  const rows = state.players.map((p) => {
    const fr = currentRow(p.steamid);
    if (!fr) return `${p.name}: NO FRAME`;
    const w = (state.replay.weaponTable || [])[(fr.weaponIdx || 1) - 1] || "?";
    return `${p.name} $${fr.money} armor=${fr.armor} hp=${fr.hp} ${w}`;
  });
  el.innerHTML = `<b>R${round} · t=${(state.pathT || 0).toFixed(1)}s</b><br>` +
    rows.map((r) => `<span>${r}</span>`).join("<br>");
  if (localStorage.getItem("rlDebugLog") === "1") {
    console.log("[RL frame]", round, (state.pathT || 0).toFixed(1), rows[0]);
  }
}

/* ---------------- grenade tooltip ---------------- */
function radarFromEvent(ev) {
  const cv = $("pathCanvas");
  const r = cv.getBoundingClientRect();
  const x = ((ev.clientX - r.left) / r.width) * RADAR;
  const y = ((ev.clientY - r.top) / r.height) * RADAR;
  return [x, y];
}

function nadeAt(ev) {
  const [x, y] = radarFromEvent(ev);
  const scale = nadeScale();
  const nades = visibleGrenades();
  let best = null, bestD = 1e9;
  nades.forEach((g) => {
    if (!g.px) return;
    const d = Math.hypot(g.px[0] - x, g.px[1] - y);
    const radius = g.type === "smoke" ? 144 / scale : g.type === "fire" ? 90 / scale : 16;
    if (d <= radius + 6 && d < bestD) { best = g; bestD = d; }
  });
  return best;
}

(function bindPathTooltip() {
  const cv = $("pathCanvas"), tip = $("pathTooltip");
  if (!cv || !tip) return;
  cv.addEventListener("mousemove", (ev) => {
    if (state.tab !== "path" || state.pathView === "trail" || state.mapMode === "2.5d") { tip.hidden = true; return; }
    const g = nadeAt(ev);
    if (!g) { tip.hidden = true; return; }
    const mm = Math.floor(g.sec / 60), ss = String(Math.floor(g.sec % 60)).padStart(2, "0");
    const zh = { smoke: "烟雾弹", fire: "燃烧弹", flash: "闪光弹", he: "手雷" }[g.type] || "道具";
    tip.innerHTML = `<span class="who" style="color:${g.color}">${g.thrower || "?"}</span> ` +
      `在 0${mm}:${ss} 丢了${zh}`;
    const host = cv.parentElement.getBoundingClientRect();
    tip.hidden = false;
    tip.style.left = `${ev.clientX - host.left + 14}px`;
    tip.style.top = `${ev.clientY - host.top + 10}px`;
  });
  cv.addEventListener("mouseleave", () => { tip.hidden = true; });
})();


/* ------------------------------------------------------------------ live coach */
function liveSnapshot() {
  const round = state.currentRound || state.pathRound || 1;
  const d = state.pathDetail && state.pathDetail.round === round ? state.pathDetail : null;
  const rd = (state.replay.rounds || []).find((r) => r.num === round) || {};
  const t = state.pathT || 0;
  let frames = d?.frames;
  if (!frames) {
    const pos = (state.replay.positions || []).find((p) => p.round === round);
    frames = pos?.frames || [];
  }
  const cur = frames.length ? frameAt(frames, t) : null;
  const alive = { T: 0, CT: 0 };
  if (cur) {
    cur.rows.forEach((row) => {
      const p = state.players[row[0]];
      if (p && row[4]) alive[p.side] = (alive[p.side] || 0) + 1;
    });
  }
  const allKills = d?.kills || (state.replay.kills || []).filter((k) => k.round === round);
  const kills = allKills.filter((k) => k.sec <= t + 0.01);
  const plant = ((d?.plants) || (state.replay.plants || []))
    .filter((p) => p.round === round && (p.sec ?? 0) <= t)[0] || null;
  const utils = (d?.grenades || []).filter((g) => g.sec <= t);
  return {
    round, t, alive, kills, allKills,
    first: allKills[0] || null,
    recent: kills.length ? kills[kills.length - 1] : null,
    plant, utils,
    econ: { T: rd.T || {}, CT: rd.CT || {} },
    duration: d?.duration || rd.duration || 0,
  };
}

function _buyLabel(b) {
  return { pistol: "手枪局", eco: "经济局", force: "强起", full: "满编" }[b] || "未知局势";
}

function buildLive(s, tone) {
  const roast = tone === "roast";
  const round = state.currentRound || state.pathRound || 1;
  const dyn = computeDynamic(round, state.pathT || 0);
  const sideAgg = (side) => {
    let k = 0, alive = 0;
    state.players.filter((p) => p.side === side).forEach((p) => {
      const r = dyn.get(p.steamid);
      if (r) { k += r.k; alive += r.dead ? 0 : 1; }
    });
    return { k, alive };
  };
  const specialKill = (state.pathDetail?.kills || state.replay.kills || [])
    .filter((k) => k.round === round && k.sec <= (state.pathT || 0) && killKind(k) !== "gun")
    .sort((a, b) => b.sec - a.sec)[0];
  if (specialKill && (roast || state.viewMode !== "compare")) {
    const kk = killKind(specialKill);
    if (kk === "taser") {
      return `⚡ ${specialKill.victim} 的电子竞技不需要视力，被 ${specialKill.attacker} 用 200 块的电击枪直接抬走。`;
    }
    return `🔪 ${specialKill.victim} 在点位甚至没有开枪，被 ${specialKill.attacker} 用刀处刑了，建议直接退游。`;
  }
  if (state.viewMode === "compare") {
    const T = sideAgg("T"), C = sideAgg("CT");
    const lead = T.alive === C.alive ? "人数持平" : (T.alive > C.alive ? "T 方人数占优" : "CT 方人数占优");
    return roast
      ? `T ${T.k} 杀 vs CT ${C.k} 杀，${lead}，谁先送谁背锅。`
      : `对比：T 击杀 ${T.k} vs CT ${C.k}，存活 ${T.alive} vs ${C.alive}，${lead}。`;
  }
  if (state.viewMode === "team") {
    const b = sideAgg(state.teamSide);
    const nades = (state.pathDetail?.grenades || []).filter((g) => g.sec <= state.pathT).length;
    return roast
      ? `${state.teamSide} 方 ${b.k} 杀、剩 ${b.alive} 人，道具 ${nades} 颗，别浪费了。`
      : `${state.teamSide} 方本回合：击杀 ${b.k}、存活 ${b.alive}、已交道具 ${nades} 颗。`;
  }
  if (state.viewMode === "single") {
    const me = state.bySteam.get(state.focusId);
    const r = me ? dyn.get(me.steamid) : null;
    if (me && r) {
      const tag = r.dead ? "已阵亡" : `存活 · ${r.k}/${r.d}`;
      const base = roast ? `${me.name} ${tag}，ADR ${r.adr.toFixed(0)}，就这？` : `${me.name}：${tag}，当前 ADR ${r.adr.toFixed(1)}。`;
      // keep the richer situational copy for single mode by falling through when no special case
      state._liveSinglePrefix = base;
    }
  }
  const T = s.alive.T, CT = s.alive.CT;
  const eqT = s.econ.T?.equipment ?? 0, eqCT = s.econ.CT?.equipment ?? 0;
  const sec = Math.round(s.t);
  const name = (sid) => state.bySteam.get(sid)?.name || "某人";
  const siteText = s.first?.site ? `${s.first.site} 点` : "包点";

  // 1) recent first blood (only once it has actually happened)
  if (s.first && s.first.sec <= s.t && s.t - s.first.sec <= 8) {
    const killer = name(s.first.attackerSteamid), victim = name(s.first.victimSteamid);
    const adv = s.first.attackerSide === "T" ? "T" : "CT";
    return roast
      ? `${victim} 在 ${siteText} 白给，${sec}s 就送首杀，建议买张站票回家。`
      : `首杀 ${Math.round(s.first.sec)}s：${killer} 拿下 ${siteText}，${adv} 方立刻提速。`;
  }
  // 2) post plant
  if (s.plant) {
    const left = Math.max(0, Math.round(s.duration - s.t));
    return roast
      ? `包都下了还剩 ${left}s，CT 是打算包邮回防吗？`
      : `${s.plant.site || ""} 点已下包，剩 ${left}s；CT 需两人同时进点。`;
  }
  // 3) number advantage
  const diff = Math.abs(T - CT);
  if (diff >= 2) {
    const lead = T > CT ? "T" : "CT", trail = T > CT ? "CT" : "T";
    return roast
      ? `${trail} 方 ${T}:${CT} 还分散站位，是准备逐个送吗？`
      : `${lead} 方人数领先 ${diff}（${T}:${CT}），别给对手单挑机会。`;
  }
  // 4) clutch
  if (Math.min(T, CT) === 1 && s.t > 50) {
    const x = Math.max(T, CT) - 1;
    return roast
      ? `1v${x + 1} 还在原地站着，跑起来才有一点点机会。`
      : `1v${x} 残局，先拿信息再动手，别在开阔处对枪。`;
  }
  // 5) economy read before contact
  if (!s.kills.length) {
    const ecoSide = eqT < eqCT * 0.7 ? "T" : eqCT < eqT * 0.7 ? "CT" : null;
    if (ecoSide) {
      const buy = _buyLabel(s.econ[ecoSide]?.buy);
      const cheap = money(ecoSide === "T" ? eqT : eqCT);
      return roast
        ? `${ecoSide} 方 ${cheap} 的${buy}也敢冲？先把枪口对准人再说。`
        : `${ecoSide} 方${buy}（${cheap}），建议先拿信息、别硬冲。`;
    }
    return roast
      ? `${sec}s 了还没打起来，你们是来${state.replay.map}旅游的吗？`
      : `满编对峙，${sec}s 无接触，先抢中路控制。`;
  }
  // 6) fallback
  const last = s.recent ? `上一杀 ${Math.round(s.recent.sec)}s` : "还没开张";
  return roast
    ? `第 ${s.round} 回合 ${sec}s，${T}:${CT} 僵着，${last}，谁先手滑谁负责。`
    : `第 ${s.round} 回合 ${sec}s，人数 ${T}:${CT}，${last}，先控图再打。`;
}

let liveTimer = 0, livePolishTimer = 0;
function scheduleLive() {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(renderLive, 90);
}

function _clampLive(text, tone) {
  if (!text) return "";
  const first = String(text).split(/[。；;]/)[0].trim();
  const limit = tone === "roast" ? 30 : 46;
  return first.length > limit ? first.slice(0, limit) + "…" : first;
}

function renderLive({ fromLLM = false } = {}) {
  const el = $("liveText");
  if (!el || !state.replay) return;
  const s = liveSnapshot();
  const text = buildLive(s, state.tone);
  if (!fromLLM) el.textContent = _clampLive(text, state.tone);
  $("coachLive")?.classList.toggle("roast", state.tone === "roast");
  const meta = $("liveMeta");
  if (meta) meta.textContent = `R${s.round} · ${s.t.toFixed(1)}s · ${s.alive.T}:${s.alive.CT}`;
  state.live = { round: s.round, at: +s.t.toFixed(2), text };
  const cfg = llmConfig();
  if (cfg.key && cfg.baseUrl && cfg.model) {
    clearTimeout(livePolishTimer);
    livePolishTimer = setTimeout(() => polishLive(s, text), 700);
  }
}

async function polishLive(s, text) {
  const cfg = llmConfig();
  try {
    const res = await api("/api/polish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tone: state.tone,
        items: [{ title: "live", body: text }],
        context: { round: s.round, sec: Math.round(s.t), alive: s.alive },
        key: cfg.key, baseUrl: cfg.baseUrl, model: cfg.model,
      }),
    });
    const out = res.texts?.[0];
    if (res.ok && out && state.live.at === +s.t.toFixed(2)) {
      $("liveText").textContent = _clampLive(out, state.tone);
      state.live.text = out;
      state.live.llm = true;
      $("aiSource").textContent = state.tone === "roast" ? "毒舌解说 · LLM" : "顶级教练 · LLM";
    }
  } catch (e) {
    state.live.llm = false;
  }
}

function setTone(tone) {
  state.tone = tone === "roast" ? "roast" : "coach";
  localStorage.setItem("cs2tone", state.tone);
  document.querySelectorAll("#toneSeg button").forEach((b) => {
    b.classList.toggle("active", b.dataset.tone === state.tone);
  });
  renderLive();
  if (state.findings.length) runAI();
}

document.querySelectorAll("#toneSeg button").forEach((b) => {
  b.onclick = () => setTone(b.dataset.tone);
});

/* ------------------------------------------------------------------ AI coach */
function roundEconomy(r, side) { return r?.[side] || {}; }

function buildFindings() {
  const rep = state.replay;
  const out = [];
  const rounds = rep.rounds || [];

  // 1) turning point: comeback win from a cheaper buy / highest efficiency
  let comeback = null;
  rounds.forEach((r) => {
    const w = r.winner, l = w === "T" ? "CT" : "T";
    const we = r?.[w]?.equipment ?? 0, le = r?.[l]?.equipment ?? 0;
    if (le > 0 && we < le * 0.8 && (r?.[w]?.buy === "eco" || r?.[w]?.buy === "force")) {
      if (!comeback || (r?.[w]?.efficiency ?? 0) > (comeback?.[comeback.winner]?.efficiency ?? 0)) comeback = r;
    }
  });
  if (!comeback) {
    comeback = rounds.slice().sort((a, b) => (b?.[b.winner]?.efficiency ?? 0) - (a?.[a.winner]?.efficiency ?? 0))[0];
  }
  if (comeback) {
    const w = comeback.winner, l = w === "T" ? "CT" : "T";
    const e = comeback?.[w] ?? {};
    out.push({
      id: "turning",
      title: `比赛转折点：第 ${comeback.num} 回合 ${w} 方翻盘`,
      body: `${w} 方以 ${money(e.equipment)} 的投入（对手 ${money(comeback?.[l]?.equipment)}）赢下回合，`
        + `每 1000 美元换到 ${e.efficiency ?? 0} 点伤害，是全场最划算的一回合。`
        + `经济不利时不要放弃回合，靠交叉火力和道具就能把这一分咬下来。`,
      ref: `R${comeback.num} · ${e.buy || "?"} · ${e.damage ?? 0} dmg`,
    });
  }

  // 2) economy efficiency: best and worst
  const flats = [];
  rounds.forEach((r) => ["T", "CT"].forEach((s) => {
    const e = r?.[s];
    if (e && e.efficiency > 0) flats.push({ num: r.num, side: s, ...e });
  }));
  flats.sort((a, b) => b.efficiency - a.efficiency);
  if (flats.length) {
    const best = flats[0];
    const worst = flats[flats.length - 1];
    out.push({
      id: "economy",
      title: "经济效率：钱花在哪最值",
      body: `最高效：第 ${best.num} 回合 ${best.side} 方，${money(best.equipment)} 装备打出 ${best.damage} 伤害`
        + `（每 $1000 换 ${best.efficiency} 点）。最低效：第 ${worst.num} 回合 ${worst.side} 方，`
        + `${money(worst.equipment)} 只换到 ${worst.efficiency} 点，属于白买的一轮——下一局该先补枪再补甲。`,
      ref: `R${best.num} vs R${worst.num}`,
    });
  }

  // 3) personal advice (self mode) / matchup advice (pro mode)
  const myId = (state.boot.myId || "").trim();
  const my = state.players.find((p) => p.name === myId || String(p.steamid) === myId)
    || state.players.slice().sort((a, b) => (a.adr ?? 0) - (b.adr ?? 0))[0];
  if (my) {
    const deaths = (rep.kills || []).filter((k) => k.victimSteamid === my.steamid);
    const bySite = {};
    deaths.forEach((k) => { if (k.site) bySite[k.site] = (bySite[k.site] || 0) + 1; });
    const siteList = Object.entries(bySite).sort((a, b) => b[1] - a[1]);
    const worstSite = siteList[0];
    const teamAvg = (key) => {
      const mates = state.players.filter((p) => p.side === my.side);
      return mates.reduce((s, p) => s + (p.metrics?.[key] ?? 0), 0) / Math.max(1, mates.length);
    };
    const gaps = [
      ["ADR", (my.metrics?.adr ?? 0) - teamAvg("adr")],
      ["KAST", (my.metrics?.kast ?? 0) - teamAvg("kast")],
      ["首杀率", (my.metrics?.opening ?? 0) - teamAvg("opening")],
      ["存活率", (my.metrics?.survival ?? 0) - teamAvg("survival")],
    ].sort((a, b) => a[1] - b[1]);
    const weakest = gaps[0];
    const siteText = worstSite
      ? `你在 ${worstSite[0]} 点死了 ${worstSite[1]} 次（占阵亡 ${Math.round((worstSite[1] / Math.max(1, deaths.length)) * 100)}%）`
      : `你一共阵亡 ${deaths.length} 次，点位信息不足`;
    out.push({
      id: "personal",
      title: `个人提升：${my.name}（${my.side}）`,
      body: `${siteText}；相对队内最弱的一项是 ${weakest[0]}（${weakest[1] >= 0 ? "领先" : "落后"}队内均值 ${Math.abs(weakest[1]).toFixed(1)}）。`
        + (worstSite && worstSite[0] === "B"
          ? "建议换防守站位：把 B 点的站位后撤半步，等队友回防再对枪。"
          : "建议减少首个接触，让队友先吃第一枪再补。"),
      ref: `${my.kills}K/${my.deaths}D · ADR ${my.adr}`,
    });
  }

  // 4) matchup weak cell (pro mode) - reuse matrix
  const { t, ct, cells, key } = matrixData();
  let worstCell = null;
  t.forEach((tp) => ct.forEach((cp) => {
    const c = cells.get(key(tp.steamid, cp.steamid));
    if (!c) return;
    const total = c.tWins + c.ctWins;
    if (total < 3) return;
    const rate = c.tWins / total;
    if (!worstCell || rate < worstCell.rate) worstCell = { tp, cp, rate, total };
  }));
  if (worstCell) {
    out.push({
      id: "matchup",
      title: `对位短板：${worstCell.tp.name} vs ${worstCell.cp.name}`,
      body: `${worstCell.tp.name} 在这个对位上只赢 ${Math.round(worstCell.rate * 100)}%（${worstCell.total} 次交火）。`
        + `建议 T 方不要让他单独去 ${worstCell.cp.name} 的防区，改成两人同步推进；CT 方则可以让 ${worstCell.cp.name} 主动找他换血。`,
      ref: `${worstCell.total} 次对枪`,
    });
  }

  if (!out.length) {
    out.push({ id: "empty", title: "数据不足", body: "这场 demo 的回合/击杀数据太少，暂时生成不了有效建议。", ref: "" });
  }
  return out.slice(0, 4);
}

function renderFindings() {
  const host = $("aiFindings");
  host.innerHTML = "";
  state.findings.forEach((f) => {
    const el = document.createElement("article");
    el.className = "finding";
    el.innerHTML = `<h4><span>${f.title}</span><span class="src ${f.source === "llm" ? "llm" : ""}">${f.source === "llm" ? "LLM 润色" : "规则"}</span></h4>
      <p>${f.body}</p>${f.ref ? `<div class="ref">${f.ref}</div>` : ""}`;
    host.appendChild(el);
  });
  $("aiSource").textContent = state.findings.some((f) => f.source === "llm")
    ? "规则 + LLM 润色" : "规则引擎（未配置 LLM）";
}

async function runAI() {
  state.findings = buildFindings().map((f) => ({ ...f, source: "rules" }));
  renderFindings();
  const cfg = llmConfig();
  if (!cfg.key || !cfg.baseUrl || !cfg.model) return;
  try {
    const res = await api("/api/polish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: cfg.key, baseUrl: cfg.baseUrl, model: cfg.model, tone: state.tone,
        items: state.findings.map((f) => ({ title: f.title, body: f.body })),
      }),
    });
    if (res.ok && Array.isArray(res.texts)) {
      res.texts.forEach((t, i) => {
        if (state.findings[i] && t) { state.findings[i].body = t; state.findings[i].source = "llm"; }
      });
      renderFindings();
      toast("已用 LLM 润色建议");
    } else {
      toast(`润色失败，已回退模板：${res.error || "未知原因"}`);
    }
  } catch (e) {
    toast(`润色失败，已回退模板：${e.message}`);
  }
}

/* ------------------------------------------------------------------ LLM settings */
function llmConfig() {
  try {
    return JSON.parse(localStorage.getItem("cs2llm") || "{}");
  } catch (e) { return {}; }
}
function saveLlmConfig(cfg) {
  localStorage.setItem("cs2llm", JSON.stringify(cfg));
  updateLlmState();
}
function updateLlmState() {
  const cfg = llmConfig();
  const ready = !!(cfg.key && cfg.baseUrl && cfg.model);
  $("llmState").textContent = ready ? `已配置：${cfg.model}` : "未配置（用规则模板）";
  $("llmBase").value = cfg.baseUrl || "";
  $("llmModel").value = cfg.model || "";
  $("llmKey").value = cfg.key || "";
}
$("aiSettingsBtn").onclick = () => {
  const box = $("aiSettings");
  box.hidden = !box.hidden;
  updateLlmState();
};
$("llmSave").onclick = () => {
  const cfg = { baseUrl: $("llmBase").value.trim(), model: $("llmModel").value.trim(), key: $("llmKey").value.trim() };
  saveLlmConfig(cfg);
  toast("已保存到本机浏览器");
  runAI();
};
$("llmClear").onclick = () => {
  localStorage.removeItem("cs2llm");
  $("llmBase").value = ""; $("llmModel").value = ""; $("llmKey").value = "";
  updateLlmState();
  toast("已清除 LLM 配置");
};
$("aiRun")?.addEventListener("click", () => runAI());

/* ------------------------------------------------------------------ rivalry / title / poster */
const TITLES = [
  {
    id: "tracer", name: "人体描边大师",
    test: (s) => s.kpr < 0.5 && s.deaths >= s.rounds * 0.8 && s.utilityPerRound < 0.4,
    why: (s) => `KPR ${s.kpr} · 阵亡 ${s.deaths}/${s.rounds} · 道具 ${s.utilityPerRound.toFixed(2)}/回合`,
    quip: "子弹全在描边，伤害全靠队友",
  },
  {
    id: "flash", name: "闪光弹慈善家",
    test: (s) => s.flashPerRound >= 1.2 && s.kpr < 0.7,
    why: (s) => `闪光 ${s.flashPerRound.toFixed(2)}/回合 · KPR ${s.kpr}（近似判定）`,
    quip: "闪得最多，收益最少",
  },
  {
    id: "walker", name: "A 大散步王",
    test: (s) => s.survival >= 55 && s.kpr < 0.6,
    why: (s) => `存活 ${s.survival}% · KPR ${s.kpr}`,
    quip: "活得久，开火少，主打陪跑",
  },
  {
    id: "cannon", name: "人形自走炮",
    test: (s) => s.adr >= 90 && s.kpr >= 0.9,
    why: (s) => `ADR ${s.adr} · KPR ${s.kpr}`,
    quip: "伤害比话还多",
  },
  {
    id: "glue", name: "团队粘合剂",
    test: (s) => s.kast >= 75,
    why: (s) => `KAST ${s.kast}%`,
    quip: "每回合都在做事",
  },
];

function playerStats(p) {
  const rounds = state.replay.meta?.roundCount || state.replay.rounds?.length || 1;
  const gren = (state.replay.grenades || []).filter((g) => g.thrower === p.name);
  const utility = gren.length;
  const flash = gren.filter((g) => g.type === "flash").length;
  return {
    rounds,
    kpr: p.kpr ?? p.metrics?.kpr ?? 0,
    adr: p.adr ?? 0,
    kast: p.kast ?? 0,
    survival: p.survivalPct ?? 0,
    deaths: p.deaths ?? 0,
    kills: p.kills ?? 0,
    utilityPerRound: +(utility / rounds).toFixed(2),
    flashPerRound: +(flash / rounds).toFixed(2),
    flash, utility,
  };
}

function computeStory(pid) {
  const me = state.bySteam.get(pid);
  if (!me) return null;
  const kills = state.replay.kills || [];
  const nem = {}, atm = {};
  kills.forEach((k) => {
    if (k.victimSteamid === pid && k.attackerSteamid) {
      nem[k.attackerSteamid] = (nem[k.attackerSteamid] || 0) + 1;
    }
    if (k.attackerSteamid === pid && k.victimSteamid) {
      atm[k.victimSteamid] = (atm[k.victimSteamid] || 0) + 1;
    }
  });
  const top = (obj) => {
    const e = Object.entries(obj).sort((a, b) => b[1] - a[1])[0];
    if (!e) return null;
    const p = state.bySteam.get(e[0]);
    return { steamid: e[0], name: p?.name || "某人", count: e[1] };
  };
  const stats = playerStats(me);
  let title = TITLES.find((t) => t.test(stats));
  if (!title) {
    title = stats.adr >= 75
      ? { id: "steady", name: "稳健型选手", why: () => `ADR ${stats.adr} · KPR ${stats.kpr}`, quip: "数据均衡，没有明显短板" }
      : { id: "rookie", name: "稳健型选手", why: () => `ADR ${stats.adr} · KAST ${stats.kast}%`, quip: "数据均衡，没有明显短板" };
  }
  return {
    player: me, stats,
    nemesis: top(nem), atm: top(atm),
    title, titleWhy: title.why(stats), quip: title.quip || "",
  };
}

function renderStory() {
  const host = $("storyPlayer");
  if (!host || !state.players.length) return;
  const pid = state.storyPlayer || host.value;
  const story = computeStory(pid);
  if (!story) return;
  state.story = story;
  const rivals = $("storyRivals");
  if (rivals) {
    const lines = [];
    if (story.nemesis) lines.push(`这局你被 <b>${story.nemesis.name}</b> 杀了 <b>${story.nemesis.count}</b> 次，他简直是你的梦魇。`);
    if (story.atm) lines.push(`<b>${story.atm.name}</b> 被你杀了 <b>${story.atm.count}</b> 次，这局他是你的提款机。`);
    if (!lines.length) lines.push("这局你还没和任何人结下梁子。");
    rivals.innerHTML = `${lines.join("<br>")}<br><span class="muted">K ${story.stats.kills} · D ${story.stats.deaths} · 道具 ${story.stats.utility}</span>`;
  }
  const t = $("storyTitle"), why = $("storyTitleWhy");
  if (t) t.textContent = story.title.name;
  if (why) why.textContent = `${story.quip} · ${story.titleWhy}`;
}

function initStory() {
  const sel = $("storyPlayer");
  if (!sel || !state.players.length) return;
  sel.innerHTML = "";
  state.players.forEach((p) => {
    const o = document.createElement("option");
    o.value = p.steamid;
    o.textContent = `${p.side} · ${p.name}`;
    sel.appendChild(o);
  });
  const myId = (state.boot?.myId || "").trim();
  const mine = state.players.find((p) => p.name === myId || String(p.steamid) === myId);
  const saved = localStorage.getItem("cs2storyPlayer");
  const pick = mine || state.players.find((p) => String(p.steamid) === saved)
    || state.players.slice().sort((a, b) => (b.kpr ?? 0) - (a.kpr ?? 0))[0];
  state.storyPlayer = pick.steamid;
  sel.value = pick.steamid;
  sel.onchange = () => {
    state.storyPlayer = sel.value;
    localStorage.setItem("cs2storyPlayer", sel.value);
    renderStory();
  };
  renderStory();
}

/* ---------------------------------------------------------------- poster */
function posterSpecialLine() {
  const kills = state.replay.kills || [];
  const st = state.replay.meta?.specialStats || {};
  const knife = kills.filter((k) => killKind(k) === "knife").length;
  const taser = kills.filter((k) => killKind(k) === "taser").length;
  if (!knife && !taser) return "";
  const parts = [];
  if (knife) parts.push(`刀杀 x${knife}`);
  if (taser) parts.push(`电击 x${taser}`);
  return `本局处刑：${parts.join(" / ")}`;
}

function drawPoster() {
  const W = 1080, H = 1920;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  const p = story.player;
  const teamColor = state.replay.teams?.[p.side]?.color || (p.side === "T" ? "#f4c33c" : "#4ea1ff");

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#05080d");
  bg.addColorStop(0.55, "#0a1219");
  bg.addColorStop(1, "#0d1722");
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  // grid
  ctx.strokeStyle = "rgba(120,160,200,.06)"; ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 54) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y <= H; y += 54) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  // glow
  const glow = ctx.createRadialGradient(W * 0.5, 320, 40, W * 0.5, 320, 620);
  glow.addColorStop(0, `${teamColor}33`); glow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, 900);

  // header
  ctx.fillStyle = "rgba(230,240,255,.55)"; ctx.font = "600 26px Segoe UI, Microsoft YaHei";
  ctx.textAlign = "left";
  ctx.fillText("CS2 战报", 64, 96);
  ctx.textAlign = "right";
  ctx.fillText((state.replay.map || "").replace(/^de_/, "").toUpperCase(), W - 64, 96);

  // map + score
  ctx.textAlign = "center";
  ctx.fillStyle = "#e9f1fb"; ctx.font = "800 76px Segoe UI";
  ctx.fillText(`${state.replay.teams?.T?.score ?? 0} : ${state.replay.teams?.CT?.score ?? 0}`, W / 2, 210);
  ctx.fillStyle = "rgba(200,215,235,.6)"; ctx.font = "600 24px Segoe UI, Microsoft YaHei";
  ctx.fillText(`${state.replay.teams?.T?.name || "T"} vs ${state.replay.teams?.CT?.name || "CT"}`, W / 2, 252);

  const specialLine = posterSpecialLine();
  if (specialLine) {
    ctx.fillStyle = "#ffd60a";
    ctx.font = "800 46px Segoe UI, Microsoft YaHei";
    ctx.fillText(specialLine, W / 2, 322);
  }

  // avatar
  const cx = W / 2, cy = 470, r = 132;
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r + 10, 0, Math.PI * 2);
  ctx.strokeStyle = teamColor; ctx.lineWidth = 6; ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = "#101a24"; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  ctx.restore();

  const finishAvatar = (img) => {
    if (img) {
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
      ctx.drawImage(img, cx - r, cy - r, r * 2, r * 2);
      ctx.restore();
    } else {
      ctx.fillStyle = teamColor; ctx.font = "800 96px Segoe UI";
      ctx.textAlign = "center"; ctx.fillText(initials(p.name), cx, cy + 34);
    }
    drawRest();
  };

  const drawRest = () => {
    // id + side
    ctx.textAlign = "center";
    ctx.fillStyle = "#f2f7fd"; ctx.font = "800 58px Segoe UI, Microsoft YaHei";
    ctx.fillText(p.name || "?", W / 2, 690);
    ctx.fillStyle = teamColor; ctx.font = "600 26px Segoe UI, Microsoft YaHei";
    ctx.fillText(`${p.side === "T" ? "T 方 · 进攻" : "CT 方 · 防守"}${p.team ? " · " + p.team.toUpperCase() : ""}`, W / 2, 730);

    // title
    ctx.fillStyle = "rgba(160,180,205,.75)"; ctx.font = "600 24px Segoe UI, Microsoft YaHei";
    ctx.fillText("抽 象 称 号", W / 2, 818);
    ctx.save();
    ctx.shadowColor = teamColor; ctx.shadowBlur = 42;
    ctx.fillStyle = "#f4fff9"; ctx.font = "800 92px Segoe UI, Microsoft YaHei";
    ctx.fillText(story.title.name, W / 2, 920);
    ctx.restore();
    ctx.fillStyle = "rgba(190,205,225,.7)"; ctx.font = "500 24px Segoe UI, Microsoft YaHei";
    ctx.fillText(story.titleWhy.slice(0, 42), W / 2, 968);

    // radar
    drawPosterRadar(ctx, W / 2, 1215, 210, p, teamColor);

    // stats grid
    const stats = [
      ["K / D / A", `${p.kills}/${p.deaths}/${p.assists}`],
      ["ADR", `${p.adr}`], ["KAST", `${p.kast}%`], ["首杀", `${p.openingKills ?? 0}`],
    ];
    const gx = 120, gy = 1500, cw = (W - gx * 2) / 4;
    stats.forEach(([k, v], i) => {
      const x = gx + cw * i;
      ctx.fillStyle = "rgba(170,190,215,.6)"; ctx.font = "600 20px Segoe UI, Microsoft YaHei";
      ctx.textAlign = "center"; ctx.fillText(k, x + cw / 2, gy);
      ctx.fillStyle = "#eaf2fc"; ctx.font = "800 40px Segoe UI";
      ctx.fillText(v, x + cw / 2, gy + 48);
    });

    // rivalry
    const y0 = 1620;
    ctx.textAlign = "left"; ctx.font = "600 22px Segoe UI, Microsoft YaHei";
    if (story.nemesis) {
      ctx.fillStyle = "#ff9d92";
      ctx.fillText(`苦主 ${story.nemesis.name} · 杀你 ${story.nemesis.count} 次`, 80, y0);
    }
    if (story.atm) {
      ctx.fillStyle = "#9ee9c4";
      ctx.fillText(`提款机 ${story.atm.name} · 被你杀 ${story.atm.count} 次`, 80, y0 + 40);
    }

    // footer
    ctx.textAlign = "center"; ctx.fillStyle = "rgba(150,170,195,.5)";
    ctx.font = "500 20px Segoe UI, Microsoft YaHei";
    ctx.fillText("CS2 DEMO ANALYZER · 本地生成 · 无数据出网", W / 2, H - 46);
  };

  const src = p.photo || (p.steamid ? `/api/avatar/${p.steamid}` : null);
  if (!src) { finishAvatar(null); return cv; }
  const img = new Image();
  let done = false;
  img.onload = () => { if (done) return; done = true; finishAvatar(img.naturalWidth ? img : null); };
  img.onerror = () => { if (!done) { done = true; finishAvatar(null); } };
  img.src = src;
  setTimeout(() => { if (!done) { done = true; finishAvatar(null); } }, 2500);
  return cv;
}

function drawPosterRadar(ctx, cx, cy, r, p, color) {
  const n = RADAR_AXES.length;
  const data = normalizedRadar(p);
  for (let ring = 1; ring <= 4; ring++) {
    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI * 2) / n;
      const rr = (r * ring) / 4;
      const x = cx + Math.cos(ang) * rr, y = cy + Math.sin(ang) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = ring === 4 ? "rgba(140,170,205,.5)" : "rgba(120,150,185,.18)";
    ctx.lineWidth = ring === 4 ? 2 : 1; ctx.stroke();
  }
  RADAR_AXES.forEach(([label], i) => {
    const ang = -Math.PI / 2 + (i * Math.PI * 2) / n;
    ctx.strokeStyle = "rgba(120,150,185,.22)"; ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r); ctx.stroke();
    ctx.fillStyle = "rgba(180,198,220,.8)"; ctx.font = "500 18px Segoe UI, Microsoft YaHei";
    ctx.textAlign = "center";
    ctx.fillText(label, cx + Math.cos(ang) * (r + 26), cy + Math.sin(ang) * (r + 26) + 6);
  });
  ctx.beginPath();
  data.forEach((d, i) => {
    const ang = -Math.PI / 2 + (i * Math.PI * 2) / n;
    const rr = r * d.norm;
    const x = cx + Math.cos(ang) * rr, y = cy + Math.sin(ang) * rr;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fillStyle = `${color}44`; ctx.fill();
  ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.stroke();
}

async function sharePoster() {
  const story = state.story || computeStory(state.storyPlayer);
  if (!story) { toast("还没有可分享的数据"); return; }
  const btn = $("shareBtn");
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = "生成中…";
  try {
    const cv = await new Promise((resolve) => {
      const c = drawPoster(story);
      // wait a tick so async avatar callbacks can land
      setTimeout(() => resolve(c), 2600);
    });
    const url = cv.toDataURL("image/png");
    state.poster = { dataURL: url, w: cv.width, h: cv.height };
    const a = document.createElement("a");
    a.download = `cs2-poster-${(story.player.name || "player").replace(/\W+/g, "_")}.png`;
    a.href = url;
    a.click();
    toast("海报已生成，正在下载");
  } catch (e) {
    toast(`海报生成失败：${e.message}`);
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}

/* ------------------------------------------------------------------ start */

/* ---------------- coach: single collapsible deep-analysis panel ---------------- */
function bindDeepPanel() {
  const btn = $("deepToggle"), panel = $("deepPanel");
  if (!btn || !panel) return;
  btn.onclick = () => {
    const open = panel.hidden;
    panel.hidden = !open;
    btn.textContent = open ? "📁 收起赛后深度分析" : "📁 查看赛后深度分析";
    btn.classList.toggle("open", open);
  };
}

/* ---------------------------------------------------------------- back to upload */
function backToUpload() {
  try {
    // clear everything the analysis page may have cached
    ["cs2run", "cs2run_boot", "replayData", "runId", "cs2_blob", "rlDebugLog"].forEach((k) => {
      sessionStorage.removeItem(k);
      localStorage.removeItem(k);
    });
    sessionStorage.clear();
  } catch (e) { /* storage may be unavailable */ }
  state.boot = null;
  state.replay = null;
  state.pathDetail = null;
  window.location.href = "/";
}


/* ---------------- map view: zoom / pan / reset + keyboard shortcuts ---------------- */
function resetMapView() {
  state.pathZoom = 1;
  state.pathPanX = 0;
  state.pathPanY = 0;
  drawPath();
}

function bindMapView() {
  const cv = $("pathCanvas");
  if (!cv) return;
  cv.addEventListener("wheel", (e) => {
    e.preventDefault();
    const z0 = state.pathZoom || 1;
    const z1 = Math.min(4, Math.max(1, z0 * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    if (z1 === z0) return;
    state.pathZoom = z1;
    if (z1 === 1) { state.pathPanX = 0; state.pathPanY = 0; }
    drawPath();
  }, { passive: false });

  let drag = null;
  cv.addEventListener("pointerdown", (e) => {
    if ((state.pathZoom || 1) <= 1) return;
    drag = { x: e.clientX, y: e.clientY, px: state.pathPanX, py: state.pathPanY };
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener("pointermove", (e) => {
    if (!drag) return;
    state.pathPanX = drag.px + (e.clientX - drag.x);
    state.pathPanY = drag.py + (e.clientY - drag.y);
    drawPath();
  });
  cv.addEventListener("pointerup", () => { drag = null; });
  cv.addEventListener("pointercancel", () => { drag = null; });

  $("pathResetView")?.addEventListener("click", () => {
    if (state.mapMode === "3d" && window.RL3D && threeReady) window.RL3D.resetCamera();
    else resetMapView();
  });
}

function isTypingTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
}

function bindKeyboardShortcuts() {
  document.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (isTypingTarget(e.target)) return;          // never hijack typing
    const key = e.key;
    if (key === " " || key === "Spacebar") {
      e.preventDefault();
      $("pathPlay")?.click();
      return;
    }
    if (key === "ArrowLeft" || key === "ArrowRight") {
      e.preventDefault();
      const dir = key === "ArrowRight" ? 1 : -1;
      if (e.shiftKey) {
        const now = state.pathRound || 1;
        const total = state.replay?.meta?.roundCount || now;
        const next = Math.min(total, Math.max(1, now + dir));
        if (next !== now) RL.gotoRound(next);
        return;
      }
      state.pathPlaying = false;
      const btn = $("pathPlay");
      if (btn) btn.textContent = "播放";
      const dur = state.pathDetail?.duration || 0;
      state.pathT = Math.max(0, Math.min(dur, (state.pathT || 0) + dir));
      drawPath();
      scheduleLive();
    }
  });
}


/* ------------------------------------------------------------------ site teach */
function _med(vals) {
  const a = vals.filter((v) => typeof v === "number" && !isNaN(v)).slice().sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : Math.round(((a[m - 1] + a[m]) / 2) * 10) / 10;
}

const BUY_LABEL = { pisto: "手枪局", pistl: "手枪局", isto: "手枪局", pisto: "手枪局", pstol: "手枪局", eco: "经济局", force: "强起", full: "满编" };
function buyLabel(b) {
  const k = String(b || "");
  return BUY_LABEL[k] || (k.includes("pist") || k.includes("isto") ? "手枪局" : (k || "?"));
}

function computeSiteTeach() {
  const r = state.replay;
  const res = { A: null, B: null };
  if (!r) return res;
  const lm = (r.radar && r.radar.landmarks) || {};
  const plants = r.plants || [];
  const grenades = r.grenades || [];
  const positions = r.positions || [];
  const rounds = r.rounds || [];
  const kills = r.kills || [];
  const players = state.players || [];
  const sitePx = (site) => (site === "A" ? lm.bombA : lm.bombB) || null;

  ["A", "B"].forEach((site) => {
    const sp = sitePx(site);
    const items = [];
    const smokesAll = [];
    rounds.forEach((rd) => {
      const plant = plants.find((x) => x.round === rd.num && x.site === site);
      if (!plant) return;
      const aSide = rd.teamASide || "T";
      const tIdx = [];
      players.forEach((p, i) => {
        const team = p.team || (p.side === "T" ? "A" : "B");
        const side = team === "A" ? aSide : (aSide === "T" ? "CT" : "T");
        if (side === "T") tIdx.push(i);
      });
      const utils = grenades.filter((g) => g.round === rd.num && g.side === "T" && g.sec <= plant.sec + 3);
      const counts = { smoke: 0, flash: 0, fire: 0, he: 0 };
      utils.forEach((g) => { if (counts[g.type] != null) counts[g.type] += 1; });
      utils.filter((g) => g.type === "smoke").forEach((g) => smokesAll.push({ x: g.px[0], y: g.px[1], sec: g.sec }));

      let entrySec = null;
      if (sp) {
        const pos = positions.find((p) => p.round === rd.num);
        for (const fr of (pos ? pos.frames : [])) {
          let hit = false;
          for (const row of fr.rows) {
            if (tIdx.indexOf(row[0]) < 0 || !row[4]) continue;
            const dx = row[1] - sp[0], dy = row[2] - sp[1];
            if (Math.hypot(dx, dy) <= 190) { hit = true; break; }
          }
          if (hit) { entrySec = fr.sec; break; }
        }
      }
      const postKills = kills.filter((k) => k.round === rd.num && k.attackerSide === "T" && k.sec > plant.sec).length;
      items.push({
        num: rd.num,
        buy: rd.T?.buy || "",
        equip: Math.round(rd.T?.equipmentAvg ?? 0),
        counts,
        firstUtil: utils.length ? Math.min(...utils.map((g) => g.sec)) : null,
        entrySec,
        plantSec: plant.sec,
        planter: (plant.player || "").trim(),
        postKills,
        win: rd.winner === "T",
      });
    });

    const clusters = [];
    smokesAll.forEach((sp2) => {
      const hit = clusters.find((c) => Math.hypot(c.x - sp2.x, c.y - sp2.y) <= 100);
      if (hit) {
        hit.n += 1;
        hit.x = (hit.x * (hit.n - 1) + sp2.x) / hit.n;
        hit.y = (hit.y * (hit.n - 1) + sp2.y) / hit.n;
      } else {
        clusters.push({ x: sp2.x, y: sp2.y, n: 1 });
      }
    });
    clusters.sort((a, b) => b.n - a.n);

    const n = items.length;
    const avg = (key) => n
      ? Math.round((items.reduce((s2, it) => s2 + (it.counts[key] || 0), 0) / n) * 10) / 10
      : 0;
    res[site] = {
      site, count: n,
      winCount: items.filter((x) => x.win).length,
      avg: { smoke: avg("smoke"), flash: avg("flash"), fire: avg("fire"), he: avg("he") },
      entryMed: _med(items.map((x) => x.entrySec)),
      plantMed: _med(items.map((x) => x.plantSec)),
      firstUtilMed: _med(items.map((x) => x.firstUtil)),
      postKillAvg: n ? Math.round((items.reduce((s2, it) => s2 + it.postKills, 0) / n) * 10) / 10 : 0,
      smokeSpots: clusters.slice(0, 3),
      items: items.sort((a, b) => a.num - b.num),
    };
  });
  return res;
}


/* ---------------- site teaching videos (Bilibili search via local backend) ---------------- */
function _tvKey(map, site) { return `${map}|${site}`; }

function ensureSiteVideos(map, site) {
  if (!state.teashVideoCache) state.teashVideoCache = {};
  if (!state.teashVideoPending) state.teashVideoPending = {};
  const key = _tvKey(map, site);
  if (state.teashVideoCache[key] || state.teashVideoPending[key]) return;
  state.teashVideoPending[key] = true;
  fetch(`/api/site-videos?map=${map}&site=${site}`)
    .then((r) => r.json())
    .then((d) => {
      state.teashVideoCache[key] = d || { videos: [] };
      delete state.teashVideoPending[key];
      if (state.tab === "teach") renderSiteVideos();
    })
    .catch(() => {
      state.teashVideoCache[key] = { videos: [], fallback: true };
      delete state.teashVideoPending[key];
      if (state.tab === "teach") renderSiteVideos();
    });
}

function renderSiteVideos() {
  const host = $("teachVideoList");
  if (!host) return;
  const map = (state.replay && state.replay.map) || "";
  const site = state.teashSite || "A";
  const key = _tvKey(map, site);
  ensureSiteVideos(map, site);
  const d = (state.teashVideoCache || {})[key];
  const hint = $("teachVideoHint");
  host.innerHTML = "";
  if (!d) {
    host.innerHTML = '<div class="tv-empty">正在 B站 搜索该点位的爆点视频…</div>';
    if (hint) hint.textContent = "搜索中…";
    return;
  }
  const vids = d.videos || [];
  if (hint) hint.textContent = vids.length
    ? `${d.cached ? "B站搜索（缓存）" : "B站搜索"} · 关键词「${d.keyword || ""}」`
    : "没有搜到相关视频";
  if (!vids.length) {
    host.innerHTML = '<div class="tv-empty">没有搜到相关视频。</div>';
  } else {
    vids.forEach((v) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "tv-row";
      const dur = v.duration || 0;
      const mm = Math.floor(dur / 60);
      const ss = String(Math.floor(dur % 60)).padStart(2, "0");
      const play = v.play >= 10000 ? `${(v.play / 10000).toFixed(1)}万` : String(v.play || 0);
      row.innerHTML =
        `<span class="tv-t">${v.title || ""}</span>` +
        `<span class="tv-m">${v.author || ""} · ▶ ${play} · ${mm}:${ss}</span>`;
      row.onclick = () => { window.open(v.url, "_blank", "noopener"); };
      host.appendChild(row);
    });
  }
  const searchUrl = d.searchUrl || "";
  if (searchUrl) {
    const more = document.createElement("a");
    more.className = "tv-link";
    more.href = searchUrl;
    more.target = "_blank";
    more.rel = "noopener";
    more.textContent = "去 B站 搜更多 ›";
    host.appendChild(more);
  }
}

const TEATCH_BASICS = [
  "满编再爆点：5 人同起，道具不全先打默认，等钱到位再合队。",
  "先默认后集中：开局 15 秒控中路，听到包点附近脚步再集体转点。",
  "先烟后闪：烟封 CT 支援口与包点掩体，闪给进点的人，别先闪光后烟。",
  "同进同出：至少 3 人同一时间进点，宁可等齐，不要一个人先进去送。",
  "下包要安全：下包前清包点、留 1 人架 CT 支援；下完立刻找掩体。",
  "守包靠交叉：枪口错开，用剩余烟/火续时间等回防，别挤在一起。",
];

function renderSiteTeach() {
  if (!state.replay) return;
  if (!state.teash) state.teash = computeSiteTeach();
  const site = state.teashSite || "A";
  const d = state.teash[site];
  document.querySelectorAll("#teachSeg button").forEach((b) => b.classList.toggle("active", b.dataset.site === site));
  const hint = $("teachHint");
  if (hint) {
    hint.textContent = d && d.count
      ? `本场 ${site} 点 ${d.count} 个下包回合 · 进攻方胜 ${d.winCount}（${Math.round((d.winCount / d.count) * 100)}%）`
      : `本场没有下包在 ${site} 点的回合`;
  }

  const stepsHost = $("teachSteps");
  if (stepsHost) {
    stepsHost.innerHTML = "";
    if (!d || !d.count) {
      stepsHost.innerHTML = '<div class="teach-empty">本场没有下包在该点的回合，切另一个点看看。</div>';
    } else {
      const buuys = {};
      d.items.forEach((it) => { buuys[it.buy] = (buuys[it.buy] || 0) + 1; });
      const mainBuy = Object.entries(buuys).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
      const f1 = (v, u = "s") => (v == null ? "—" : `${v}${u}`);
      const steps = [
        ["买起", `${buyLabel(mainBuy) || "—"}`, "看经济档位：全起 / 强起 / eco，别半买半不买。"],
        ["默认站位", "5 人同场", "开局控中路，15 秒内别暴露主攻方向。"],
        ["道具准备", `烟 ${d.avg.smoke} · 闪 ${d.avg.flash} · 火 ${d.avg.fire}`,
          `第一颗道具平均在第 ${f1(d.firstUtilMed)} 出手。`],
        ["同步进点", `约 ${f1(d.entryMed)}`, "至少 3 人同时进包点（进入 190px 邻域）。"],
        ["下包", `约 ${f1(d.plantMed)}`, "清完包点再下，留 1 人架 CT 支援。"],
        ["守包", `下包后击杀 ${d.postKillAvg}`, "下完找掩体，枪口错开，用烟/火续时间。"],
      ];
      steps.forEach(([t, m, x], i) => {
        const card = document.createElement("div");
        card.className = "ts-step";
        card.innerHTML = `<span class="ts-n">${i + 1}</span>` +
          `<div class="ts-b"><b>${t}</b><i>${m}</i></div>` +
          `<p>${x}</p>`;
        stepsHost.appendChild(card);
      });
    }
  }

  const dataHost = $("teachData");
  if (dataHost) {
    if (!d || !d.count) {
      dataHost.innerHTML = "";
    } else {
      const buList = {};
      d.items.forEach((it) => { buList[buyLabel(it.buy)] = (buList[buyLabel(it.buy)] || 0) + 1; });
      const spots = d.smokeSpots.length
        ? d.smokeSpots.map((s2, i) => `<li>烟位 ${i + 1}：(${Math.round(s2.x)}, ${Math.round(s2.y)}) × ${s2.n}</li>`).join("")
        : "<li>本场没有 T 方烟雾记录</li>";
      dataHost.innerHTML = `<h4>本场数据 · ${site} 点</h4>` +
        `<div class="td-line">样本 <b>${d.count}</b> 回合，进攻方胜 <b>${d.winCount}</b>` +
        `<span class="muted">${d.count < 3 ? "（样本少，仅供参考）" : ""}</span></div>` +
        `<div class="td-line">买起：${Object.entries(buList).map(([k, v]) => `${k} ${v}`).join(" · ")}</div>` +
        `<div class="td-line">常用烟位：</div><ul class="td-list">${spots}</ul>`;
    }
  }

  const basHost = $("teachBasics");
  if (basHost) {
    basHost.innerHTML = `<h4>基础爆点进攻 <span class="muted">（通用原则）</span></h4>` +
      `<ol class="td-list">${TEATCH_BASICS.map((x) => `<li>${x}</li>`).join("")}</ol>`;
  }

  renderSiteVideos();

  const rowsHost = $("teachRounds");
  if (rowsHost) {
    rowsHost.innerHTML = "";
    if (!d || !d.count) return;
    d.items.forEach((it) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "tr-row" + (it.win ? " win" : "");
      const cs = `烟${it.counts.smoke} 闪${it.counts.flash} 火${it.counts.fire}`;
      row.innerHTML =
        `<b>R${it.num}</b>` +
        `<span class="tr-buy">${buyLabel(it.buy)}</span>` +
        `<span class="tr-uties">${cs}</span>` +
        `<span class="tr-time">进点 ${it.entrySec == null ? "—" : `${it.entrySec}s`} · 下包 ${it.plantSec}s</span>` +
        `<span class="tr-res">${it.win ? "胜" : "负"}</span>`;
      row.onclick = () => {
        const jump = Math.max(0, (it.entrySec == null ? (it.firstUtil ?? it.plantSec) : it.entrySec) - 3);
        document.querySelector("#tabs button[data-tab=path]")?.click();
        document.querySelector("#viewSeg button[data-view=team]")?.click();
        document.querySelector("#teamSeg button[data-team=T]")?.click();
        document.querySelector("#pathViewSeg button[data-pv=all]")?.click();
        RL.gotoRound(it.num);
        const started = Date.now();
        const timer = setInterval(() => {
          const dd = RL.state.pathDetail;
          if (dd && dd.round === it.num && RL.state.pathRound === it.num) {
            clearInterval(timer);
            RL.seekPath(jump);
          } else if (Date.now() - started > 5000) {
            clearInterval(timer);
          }
        }, 120);
      };
      rowsHost.appendChild(row);
    });
  }
}

window.RL = {
  state,
  boot,
  drawHeatmap,
  drawRadarChart,
  renderEconomy,
  runAI,
  loadRoundDetail,
  setTone,
  pathStats,
  posterSpecialLine,
  backToUpload,
  resetMapView,
  gunLabel,
  cleanWeaponName,
  computeDynamic,
  computeSiteTeach,
  renderSiteTeach,
  renderSiteVideos,
  killKind,
  nadeDebug: () => ({
    active: visibleGrenades().map((g) => ({ type: g.type, thrower: g.thrower, sec: g.sec, age: +g.age.toFixed(2) })),
    clusters: clusterGrenades(visibleGrenades()).map((c) => ({ type: c.type, n: c.items.length })),
  }),
  renderAll,
  renderLive,
  liveSnapshot,
  liveText: () => $("liveText")?.textContent || "",
  story: () => state.story,
  renderStory,
  sharePoster,
  posterDataURL: () => state.poster?.dataURL || null,
  posterSize: () => (state.poster ? [state.poster.w, state.poster.h] : null),
  setStoryPlayer: (pid) => {
    state.storyPlayer = pid;
    const sel = $("storyPlayer");
    if (sel) sel.value = pid;
    renderStory();
  },
  seekPath(t) {
    state.pathT = Math.max(0, Math.min(t, state.pathDetail?.duration || t));
    state.pathPlaying = false;
    const btn = $("pathPlay");
    if (btn) btn.textContent = "播放";
    drawPath();
    scheduleLive();
  },
  gotoRound(n) {
    state.pathRound = n;
    state.currentRound = n;
    state.pathT = 0;
    return loadRoundDetail(n);
  },
  snapshot() {
    return {
      round: state.currentRound ?? state.pathRound,
      detailRound: state.pathDetail?.round ?? null,
      pathT: +state.pathT.toFixed(3),
      frameIndex: state.currentFrameIndex ?? null,
      tab: state.tab,
      playing: state.pathPlaying,
    };
  },
};
boot().then(() => {
  updateLlmState();
  if (!state.boot.bootDone) {
    sessionStorage.setItem("cs2run", JSON.stringify(state.boot));
  }
}).catch((e) => {
  document.body.insertAdjacentHTML("beforeend",
    `<div class="toast" style="display:block">加载失败：${e.message}，请回到上传页重试。</div>`);
});