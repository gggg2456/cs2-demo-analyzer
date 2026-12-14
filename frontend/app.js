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