/* Upload page: pick a demo, choose mode, watch the parse job. */
const $ = (id) => document.getElementById(id);
const state = { file: null, mode: "pro", uploading: false };

function toast(msg, ms = 3600, href = "", corner = false) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  el.style.cursor = href ? "pointer" : "default";
  el.classList.toggle("toast-corner", !!corner);
  el.onclick = href ? () => window.open(href, "_blank", "noopener") : null;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms);
}

function human(bytes) {
  const u = ["B", "KB", "MB", "GB"];
  let i = 0, n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
}

function setPicked(file) {
  if (!file) return;
  if (!/\.dem$/i.test(file.name)) {
    showErr("请拖入 CS2 的 .dem 录像文件");
    toast("请拖入 CS2 的 .dem 录像文件", 4200);
    return;
  }
  state.file = file;
  $("picked").hidden = false;
  $("picked").innerHTML = `<b>${file.name}</b> <span class="muted">${human(file.size)}</span>`;
  $("startBtn").disabled = false;
  hideErr();
}

function showErr(msg) {
  const el = $("err");
  el.hidden = false;
  el.textContent = msg;
}
function hideErr() { $("err").hidden = true; }

function setProgress(pct, stage) {
  $("progressBox").hidden = false;
  $("progressBar").style.width = `${Math.max(2, Math.min(100, pct))}%`;
  $("pct").textContent = `${Math.round(pct)}%`;
  if (stage) $("stage").textContent = stage;
}

/* ---------------------------------------------------------------- splash */
function hideSplash() {
  const el = $("splash-screen");
  if (!el || el.dataset.done === "1") return;
  el.dataset.done = "1";
  el.classList.add("hide");
  setTimeout(() => { el.style.display = "none"; el.remove(); }, 700);
}

async function bootSplash() {
  const fill = $("splashFill"), tip = $("splashTip");
  if (!fill) return;
  let pct = 10;
  const tick = setInterval(() => {
    pct = Math.min(92, pct + 6 + Math.random() * 8);
    fill.style.width = `${pct}%`;
  }, 220);
  const done = (ok) => {
    clearInterval(tick);
    fill.style.width = "100%";
    if (tip) tip.textContent = ok
      ? "引擎就绪，正在进入…"
      : "后端未就绪，请查看 EXE 同级的 app_debug.log";
    setTimeout(hideSplash, ok ? 260 : 900);
  };
  const started = Date.now();
  while (Date.now() - started < 6000) {
    try {
      const r = await fetch("/api/health", { cache: "no-store" });
      if (r.ok) { done(true); return; }
    } catch (e) { /* backend warming up */ }
    await new Promise((r) => setTimeout(r, 350));
  }
  done(false);
}

bootSplash();

/* ---------------------------------------------------------------- upload */
async function start() {
  if (!state.file || state.uploading) return;
  state.uploading = true;
  $("startBtn").disabled = true;
  setProgress(4, "上传中…");
  const fd = new FormData();
  fd.append("file", state.file);
  fd.append("mode", state.mode);
  fd.append("my_id", ($("myId").value || "").trim());

  let job;
  try {
    const r = await fetch("/api/upload", { method: "POST", body: fd });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    job = data;
  } catch (e) {
    state.uploading = false;
    $("startBtn").disabled = false;
    showErr(`上传失败：${e.message}`);
    setProgress(0, "失败");
    return;
  }

  const runId = job.runId;
  sessionStorage.setItem("cs2run_boot", JSON.stringify({
    runId, mode: state.mode, myId: ($("myId").value || "").trim(), name: state.file.name,
  }));

  if (job.status === "done") {
    go(runId);
    return;
  }

  let dots = 0;
  while (true) {
    await new Promise((r) => setTimeout(r, 800));
    let j;
    try {
      const r = await fetch(`/api/job/${runId}`);
      j = await r.json();
    } catch (e) {
      continue;
    }
    dots = (dots + 1) % 4;
    setProgress(j.progress ?? 10, `${j.stage || "解析中"}${".".repeat(dots)}`);
    if (j.status === "done") { go(runId, j); return; }
    if (j.status === "error") {
      state.uploading = false;
      $("startBtn").disabled = false;
      showErr(`解析失败：${j.error || "未知错误"}`);
      return;
    }
  }
}

function go(runId, job) {
  sessionStorage.setItem("cs2run", JSON.stringify({
    runId,
    mode: state.mode,
    myId: ($("myId").value || "").trim(),
    map: job?.map || null,
  }));
  location.href = "/replay";
}

/* ---------------------------------------------------------------- wiring */
$("pickBtn").onclick = () => $("fileInput").click();
$("fileInput").onchange = (e) => setPicked(e.target.files[0]);
$("startBtn").onclick = start;
const card = $("dropCard");
["dragenter", "dragover"].forEach((ev) => card.addEventListener(ev, (e) => {
  e.preventDefault();
  card.classList.add("drag");
}));
["dragleave", "drop"].forEach((ev) => card.addEventListener(ev, (e) => {
  e.preventDefault();
  card.classList.remove("drag");
}));
card.addEventListener("drop", (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (f) setPicked(f);
});

document.querySelectorAll(".mode-card").forEach((cardEl) => {
  cardEl.onclick = () => {
    state.mode = cardEl.dataset.mode || "pro";
    document.querySelectorAll(".mode-card").forEach((c) => c.classList.toggle("active", c === cardEl));
    $("selfBox").hidden = state.mode !== "self";
  };
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

const RELEASES = "https://github.com/gggg2456/cs2-demo-analyzer/releases/latest";
let appVersion = "1.0.21";

fetch("/api/health").then((r) => r.json()).then((h) => {
  if ($("ver")) $("ver").textContent = `${h.awpy || "awpy"} · ${h.engine || ""}`;
  const foot = document.querySelector(".foot");
  if (h.version) appVersion = h.version;
  if (foot) {
    foot.textContent = `Version ${appVersion} · Powered by awpy`;
    foot.title = "点击检查更新";
    foot.onclick = () => {
      toast(`当前已是最新版本（v${appVersion}） · 点击本提示打开 Release 页面`, 6000, RELEASES);
    };
  }
}).catch(() => {});


/* ================================================================ account */
const ACC_KEY = "cs2steam";
function accLoad() {
  try {
    const d = JSON.parse(localStorage.getItem(ACC_KEY) || "null") || {};
    return { steamid: d.steamid || "", nick: d.nick || "", items: d.items || [], offine: !!d.offine };
  } catch (e) {
    return { steamid: "", nick: "", items: [], offine: false };
  }
}
function accSave(a) { localStorage.setItem(ACC_KEY, JSON.stringify(a)); }

function accRender() {
  const a = state.acc || accLoad();
  state.acc = a;
  const st = $("accStatus");
  if (st) {
    st.textContent = a.steamid
      ? `已绑定 SteamID64：${a.steamid}${a.nick ? `（${a.nick}）` : ""}${a.offine ? " · 离线（无法连接 Steat 社区）" : ""}`
      : "未绑定";
  }
  const si = $("accSteamid");
  if (si && !si.value) si.value = a.steamid || "";
  const items = a.items || [];
  const total = items.reduce((s2, x) => s2 + (+x.price || 0), 0);
  const tot = $("accTotal");
  if (tot) tot.textContent = `总价：¥${total.toFixed(2)} · ${items.length} 件`;
  const host = $("accItems");
  if (!host) return;
  host.innerHTML = "";
  if (!items.length) {
    host.innerHTML = '<div class="muted">还没有库存记录：可在下方手动添加饰品与价格。</div>';
    return;
  }
  items.forEach((x, i) => {
    const row = document.createElement("div");
    row.className = "acc-item";
    row.innerHTML =
      `<span class="ai-n">${x.name || "?"}</span>` +
      `<span class="ai-p">¥${(+x.price || 0).toFixed(2)}</span>` +
      `<button class="ghost small ai-x" type="button" title="删除">×</button>`;
    const del = row.querySelector(".ai-x");
    if (del) del.onclick = () => { a.items.splice(i, 1); accSave(a); accRender(); };
    host.appendChild(row);
  });
}

async function accBindNow() {
  const a = state.acc || accLoad();
  const id = ($("accSteamid").value || "").trim();
  if (!/^\d{8,20}$/.test(id)) { toast("SteamID64 应该是 8–20 位数字"); return; }
  a.steamid = id; a.offine = false; accSave(a); accRender();
  toast("已绑定 SteamID64（本机保存）");
  try {
    const r = await fetch(`/api/steam-profile?steamid=${id}`);
    const d = await r.json();
    if (d.ok && d.nick) { a.nick = d.nick; accSave(a); accRender(); }
    else if (d.offine) { a.offine = true; accSave(a); accRender(); }
  } catch (e) {
    a.offine = true; accSave(a); accRender();
  }
}

async function accRefresh() {
  const a = state.acc || accLoad();
  const note = $("accNote");
  if (!a.steamid) { if (note) note.textContent = "先绑定 SteamID64 再刷新库存。"; return; }
  if (note) note.textContent = "正在尝试连接 Steat 社区获取库存 / 价格…";
  try {
    const r = await fetch(`/api/steam-inventory?steamid=${a.steamid}`);
    const d = await r.json();
    if (d.ok && d.items && d.items.length) {
      a.items = d.items; a.offine = false; accSave(a); accRender();
      if (note) note.textContent = `已从 Steat 社区获取 ${d.items.length} 件库存。`;
    } else {
      a.offine = true; accSave(a); accRender();
      if (note) note.textContent = (d.reason || "无法获取在线库存") + " · 已保留本地清单。";
    }
  } catch (e) {
    a.offine = true; accSave(a); accRender();
    if (note) note.textContent = "无法连接本地服务或 Steat 社区 · 已保留本地清单。";
  }
}

$("accBtn")?.addEventListener("click", () => {
  const p = $("accPanel");
  if (!p) return;
  p.hidden = !p.hidden;
  if (!p.hidden) accRender();
});
$("accClose")?.addEventListener("click", () => { if ($("accPanel")) $("accPanel").hidden = true; });
$("accBind")?.addEventListener("click", accBindNow);
$("accRefresh")?.addEventListener("click", accRefresh);
$("accUnbind")?.addEventListener("click", () => {
  state.acc = { steamid: "", nick: "", items: [], offine: false };
  accSave(state.acc);
  if ($("accSteamid")) $("accSteamid").value = "";
  accRender();
});
$("accAdd")?.addEventListener("click", () => {
  const a = state.acc || accLoad();
  const name = ($("accItemName").value || "").trim();
  const price = +($("accItemPrice").value || 0);
  if (!name) { toast("先填饰品名"); return; }
  a.items.push({ name, price: price || 0 });
  accSave(a); accRender();
  if ($("accItemName")) $("accItemName").value = "";
  if ($("accItemPrice")) $("accItemPrice").value = "";
});

accRender();

/* ================================================================ 道具教学专区（网上教程 · 点进去才展开） */
const UT_MAPS = [
  ["de_dust2", "DUST2"], ["de_mirage", "MIRAGE"], ["de_inferno", "INFERNO"],
  ["de_nuke", "NUKE"], ["de_ancient", "ANCIENT"], ["de_anubis", "ANUBIS"],
];
const utCache = {};

function tpRenderMaps() {
  const host = $("tpMaps");
  if (!host) return;
  host.innerHTML = "";
  UT_MAPS.forEach(([id, label]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tp-map" + (state.utMap === id ? " active" : "");
    b.textContent = label;
    b.onclick = () => tpShowMap(id);
    host.appendChild(b);
  });
}

async function tpShowMap(mapId) {
  state.utMap = mapId;
  tpRenderMaps();
  const host = $("tpList"), hint = $("tpHint");
  if (!host) return;
  host.innerHTML = '<div class="tp-empty">正在搜索该地图的道具教学视频…</div>';
  if (hint) hint.textContent = "搜索中…";
  let d = utCache[mapId];
  if (!d) {
    try {
      const r = await fetch(`/api/utility-videos?map=${mapId}`);
      d = await r.json();
      utCache[mapId] = d;
    } catch (e) {
      d = { videos: [], offine: true };
      utCache[mapId] = d;
    }
  }
  if (state.utMap !== mapId) return;
  const vids = (d && d.videos) || [];
  if (hint) {
    hint.textContent = vids.length
      ? `B站搜索 · 关键词「${d.keyword || ""}」${d.cached ? "（缓存）" : ""} · 共 ${vids.length} 条`
      : "没有搜到相关视频";
  }
  host.innerHTML = "";
  if (!vids.length) {
    host.innerHTML = '<div class="tp-empty">没有搜到相关教程视频。</div>';
  } else {
    vids.forEach((v) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "tp-row";
      const dur = v.duration || 0;
      const mm = Math.floor(dur / 60);
      const ss = String(Math.floor(dur % 60)).padStart(2, "0");
      const play = v.play >= 10000 ? `${(v.play / 10000).toFixed(1)}万` : String(v.play || 0);
      row.innerHTML =
        (v.pic ? `<img class="tp-cover" src="${v.pic}" alt="">` : "") +
        `<span class="tp-info">` +
          `<span class="tp-t">${v.title || ""}</span>` +
          `<span class="tp-m">${v.author || ""} · ▶ ${play} · ${mm}:${ss}</span>` +
        `</span>`;
      row.onclick = () => { window.open(v.url, "_blank", "noopener"); };
      host.appendChild(row);
    });
  }
  if (d && d.searchUrl) {
    const more = document.createElement("a");
    more.className = "tp-more";
    more.href = d.searchUrl;
    more.target = "_blank";
    more.rel = "noopener";
    more.textContent = "去 B站 搜更多 ›";
    host.appendChild(more);
  }
  if (state.ut3d) tpShow3d(mapId);
}

/* ---------------- 3D 爆点图 (local Three.js, from parsed demo spots) ---------------- */
state.ut3d = false;

async function tpShow3d(mapId) {
  const wrap = $("tp3dWrap"), hint = $("tp3dHint");
  if (!wrap) return;
  if (!state.utTeach) {
    try {
      const r = await fetch("/api/utility-teach");
      state.utTeach = await r.json();
    } catch (e) {
      state.utTeach = { maps: [] };
    }
  }
  wrap.hidden = false;
  const entry = ((state.utTeach || {}).maps || []).find((m) => m.map === mapId);
  if (!entry || !(entry.spots || []).length) {
    if (window.RLN3D) window.RLN3D.dispose();
    if (hint) hint.textContent = "该地图暂无 3D 爆点数据（目前只有已解析过样本的地图有）";
    return;
  }
  if (!window.RLN3D) {
    if (hint) hint.textContent = "3D 引擎还在加载，请稍后重试";
    return;
  }
  setTimeout(() => {
    if (!state.ut3d || state.utMap !== mapId) return;
    const ok = window.RLN3D.show({
      canvas: $("tp3dCanvas"), container: $("tp3dStage"),
      radarUrl: entry.radarImage || ("/assets/maps/" + mapId + "_radar.png"),
      scale: entry.scale, landmarks: entry.landmarks || {}, spots: entry.spots || [],
    });
    if (hint) hint.textContent = ok
      ? `${entry.name} · ${entry.rounds} 回合样本 · ${entry.spots.length} 个落点（拖拽旋转 / 滚轮缩放）`
      : "WebGL 初始化失败";
  }, 60);
}

$("tp3dBtn")?.addEventListener("click", () => {
  state.ut3d = !state.ut3d;
  if ($("tp3dBtn")) $("tp3dBtn").textContent = state.ut3d ? "🎯 收起 3D 爆点图" : "🎯 3D 爆点图";
  if (state.ut3d) {
    tpShow3d(state.utMap || "de_dust2");
  } else {
    if ($("tp3dWrap")) $("tp3dWrap").hidden = true;
    if (window.RLN3D) window.RLN3D.dispose();
  }
});
$("tp3dClose")?.addEventListener("click", () => {
  state.ut3d = false;
  if ($("tp3dBtn")) $("tp3dBtn").textContent = "🎯 3D 爆点图";
  if ($("tp3dWrap")) $("tp3dWrap").hidden = true;
  if (window.RLN3D) window.RLN3D.dispose();
});

$("utEntry")?.addEventListener("click", () => {
  const page = $("tpage");
  if (!page) return;
  page.hidden = false;
  if (document.body) document.body.classList.add("tp-open");
  tpShowMap(state.utMap || "de_dust2");
});
$("tpBack")?.addEventListener("click", () => {
  const page = $("tpage");
  if (page) page.hidden = true;
  if (document.body) document.body.classList.remove("tp-open");
  state.ut3d = false;
  if ($("tp3dBtn")) $("tp3dBtn").textContent = "🎯 3D 爆点图";
  if ($("tp3dWrap")) $("tp3dWrap").hidden = true;
  if (window.RLN3D) window.RLN3D.dispose();
});


/* ================================================================ 音乐盒（背景音乐 · 网上热度最高） */
const mb = { box: null, idx: 0, playing: false };

async function mbLoad() {
  try {
    const r = await fetch("/api/music-box");
    const d = await r.json();
    if (d && d.box && (d.box.tracks || []).length) mb.box = d.box;
  } catch (e) { /* keep previous */ }
  mbRender();
}

function mbRender() {
  const box = mb.box;
  const nameEl = $("mbBoxName"), nowEl = $("mbNow"), mini = $("mbMini"), list = $("mbList");
  if (!box || !(box.tracks || []).length) {
    if (nameEl) nameEl.textContent = "加载中…";
    if (mini) mini.textContent = "加载中…";
    return;
  }
  const tks = box.tracks || [];
  if (nameEl) nameEl.textContent = `${box.name || ""} · ${Math.round((box.playCount || 0) / 100000000)} 亿播放`;
  if (mini) mini.textContent = `${box.name || "音乐盒"} · ${tks.length} 首`;
  const i = Math.min(mb.idx, Math.max(0, tks.length - 1));
  const cur = tks[i];
  if (nowEl) nowEl.textContent = cur ? `${cur.name || ""} — ${cur.artist || ""}` : "—";
  if (list) {
    list.innerHTML = "";
    tks.forEach((t, j) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "mb-row" + (j === i ? " active" : "");
      const dur = t.duration || 0;
      const mm = Math.floor(dur / 60);
      const ss = String(Math.floor(dur % 60)).padStart(2, "0");
      row.innerHTML =
        `<span class="mb-n">${j + 1}. ${t.name || ""}</span>` +
        `<span class="mb-a">${t.artist || ""} · ${mm}:${ss}</span>`;
      row.onclick = () => { mbPlay(j); };
      list.appendChild(row);
    });
  }
}

function mbPlay(idx) {
  const box = mb.box;
  if (!box) return;
  const tks = box.tracks || [];
  if (!tks.length) return;
  if (idx != null) mb.idx = ((idx % tks.length) + tks.length) % tks.length;
  const t = tks[mb.idx];
  const audio = $("mbAudio");
  if (!audio || !t) return;
  audio.src = t.url;
  audio.volume = (+($("mbVol").value || 35)) / 100;
  try { audio.play(); } catch (e) {}
  mb.playing = true;
  const btn = $("mbPlay");
  if (btn) btn.textContent = "⏸ 暂停";
  mbRender();
}

function mbStop() {
  const audio = $("mbAudio");
  if (audio) audio.pause();
  mb.playing = false;
  const btn = $("mbPlay");
  if (btn) btn.textContent = "▶ 播放";
  mbRender();
}

$("mbBtn")?.addEventListener("click", () => {
  const panel = $("mbPanel");
  if (!panel) return;
  panel.hidden = !panel.hidden;
  if (!panel.hidden) mbLoad();
});
$("mbClose")?.addEventListener("click", () => { if ($("mbPanel")) $("mbPanel").hidden = true; });
$("mbPlay")?.addEventListener("click", () => { if (mb.playing) mbStop(); else mbPlay(); });
$("mbNext")?.addEventListener("click", () => { mbPlay((mb.idx || 0) + 1); });
$("mbPrev")?.addEventListener("click", () => { mbPlay((mb.idx || 0) - 1); });
$("mbVol")?.addEventListener("input", () => {
  const audio = $("mbAudio");
  if (audio) audio.volume = (+($("mbVol").value || 35)) / 100;
});
$("mbAudio")?.addEventListener("ended", () => { mbPlay((mb.idx || 0) + 1); });

mbLoad();
