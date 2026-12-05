/* Upload page: pick a demo, choose mode, watch the parse job. */
const $ = (id) => document.getElementById(id);
const state = { file: null, mode: "pro", uploading: false, steamMatch: "" };

function toast(msg, ms = 3600) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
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
    showErr("只接受 .dem 文件（CS2 的 demo 扩展名）");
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

/* ---------------------------------------------------------------- link input */
const STEAM_ID_RE = /CSGO-[A-Z0-9]{5}(?:-[A-Z0-9]{5}){4}/i;
const BLOCKED_HOSTS = ["5eplay.com", "5eplay", "wanmei.com", "csgo.wanmei.com", "perfectworld.com.cn",
  "perfectworld", "pwesports", "5e.cn"];

function classifyLink(raw) {
  const link = (raw || "").trim();
  if (!link) return { kind: "empty" };
  if (/^steam:\/\//i.test(link)) return { kind: "steam", link };
  let host = "";
  try { host = new URL(link).hostname.toLowerCase(); } catch (e) { return { kind: "unknown", link }; }
  if (BLOCKED_HOSTS.some((h) => host === h || host.endsWith("." + h) || host.includes(h))) {
    return { kind: "blocked", link, host };
  }
  if (host.endsWith("hltv.org")) return { kind: "hltv", link, host };
  if (/\.dem(\?|#|$)/i.test(link)) return { kind: "dem", link, host };
  if (/\.zip(\?|#|$)/i.test(link)) return { kind: "zip", link, host };
  if (/\.rar(\?|#|$)/i.test(link)) return { kind: "rar", link, host };
  return { kind: "page", link, host };
}

function showSteamPanel(link) {
  const m = link.match(STEAM_ID_RE);
  state.steamMatch = m ? m[0].toUpperCase() : "";
  $("steamPanel").hidden = false;
  $("steamMatchId").textContent = state.steamMatch || "未识别到 ID";
  $("linkHint").textContent = "已识别 steam:// 链接：国服官匹需要在游戏内下载，请让好友发本地 .dem 文件拖入解析。";
}

async function submitLink() {
  const raw = $("linkInput").value;
  const info = classifyLink(raw);
  $("steamPanel").hidden = true;
  hideErr();

  if (info.kind === "steam") { showSteamPanel(info.link); return; }
  if (info.kind === "blocked") {
    showErr("该平台（5E / 完美）有登录防盗链限制，请前往网页点击下载后，手动拖入 .dem 文件。💡 若该平台提供公开下载链接，也可以直接粘贴那个 .dem / .zip 直链。");
    $("linkHint").textContent = `识别到平台域名：${info.host}`;
    return;
  }
  if (info.kind === "empty") { showErr("先粘贴一个链接。"); return; }
  if (info.kind === "unknown") { showErr("看不懂这个链接，请用 http(s):// 或 steam:// 开头。"); return; }
  if (info.kind === "rar") {
    showErr("服务器没有 RAR 解压器：请在本机解压出 .dem 后拖入，或改用 .zip / .dem 直链。");
    return;
  }

  $("linkBtn").disabled = true;
  setProgress(6, info.kind === "hltv" ? "识别 HLTV 页面…" : "下载中…");
  try {
    const r = await fetch("/api/upload-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: info.link, mode: state.mode, my_id: ($("myId").value || "").trim() }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    sessionStorage.setItem("cs2run_boot", JSON.stringify({
      runId: data.runId, mode: state.mode, myId: ($("myId").value || "").trim(), name: info.link,
    }));
    await pollJob(data.runId, data.status === "done");
  } catch (e) {
    showErr(`链接解析失败：${e.message}`);
    setProgress(0, "失败");
  } finally {
    $("linkBtn").disabled = false;
  }
}

async function pollJob(runId, alreadyDone) {
  if (alreadyDone) { go(runId); return; }
  let dots = 0;
  while (true) {
    await new Promise((r) => setTimeout(r, 800));
    let j;
    try { j = await (await fetch(`/api/job/${runId}`)).json(); } catch (e) { continue; }
    dots = (dots + 1) % 4;
    setProgress(j.progress ?? 10, `${j.stage || "处理中"}${".".repeat(dots)}`);
    if (j.status === "done") { go(runId, j); return; }
    if (j.status === "error") throw new Error(j.error || "解析失败");
  }
}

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
$("linkBtn").onclick = submitLink;

const LINK_HINT = {
  steam: "将在本机识别官匹对局 ID，不会把链接发给服务器。",
  blocked: "5E / 完美有登录防盗链，只能手动下载后再拖入。",
  hltv: "将抓取 HLTV 页面并尝试下载其中的 demo。",
  dem: "将直接下载 .dem 并开始解析。",
  zip: "将下载并解压 .zip，取其中最大的 .dem。",
  rar: "RAR 需要在本机解压，服务器没有解压器。",
  unknown: "只支持 http(s):// 或 steam:// 开头的链接。",
  empty: "steam:// 链接只在本机识别，不会发往服务器；5E / 完美需要先手动下载。",
};
$("linkInput").addEventListener("input", () => {
  const info = classifyLink($("linkInput").value);
  $("linkHint").textContent = LINK_HINT[info.kind] || "";
  $("steamPanel").hidden = info.kind !== "steam";
});
$("linkInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); submitLink(); }
});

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

document.querySelectorAll('input[name="mode"]').forEach((el) => {
  el.onchange = () => {
    state.mode = el.value;
    $("selfBox").hidden = state.mode !== "self";
  };
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

fetch("/api/health").then((r) => r.json()).then((h) => {
  $("ver").textContent = `${h.awpy || "awpy"} · ${h.engine || ""}`;
}).catch(() => {});