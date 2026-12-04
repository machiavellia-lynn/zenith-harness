// Zenith Agents — Spike S1 frontend (plain JS, no bundler).
//
// AGENT REGISTRY (frontend side): the sidebar agent list and the DM views
// are built from the AGENTS array below. Adding a new agent — e.g. Oiru
// after his Hermes migration — takes ONE entry here plus one entry in the
// Rust registry (crates/zenith-core). No view code changes.
const AGENTS = [
  { id: "focalors", name: "Focalors", role: "Muse · web panel",     kind: "webview" },
  { id: "kei",      name: "Kei",      role: "Hermes · coordinator", kind: "hermes" },
  { id: "luna",     name: "Luna",     role: "Hermes · Discord",     kind: "hermes" },
  { id: "sta",      name: "STA",      role: "Hermes · STA content", kind: "hermes" },
  // Future entry (do NOT enable before his migration is done):
  // { id: "oiru", name: "Oiru", role: "Hermes · —", kind: "hermes" },
];

const tauri = window.__TAURI__ || null;
const invoke = tauri && tauri.core ? tauri.core.invoke : null;

let activeView = "general";
let focalorsCreated = false;

// ---------- build sidebar + DM views from AGENTS ----------
const agentList = document.getElementById("agent-list");
const content = document.getElementById("content");

for (const a of AGENTS) {
  const btn = document.createElement("button");
  btn.className = "side-item agent";
  btn.dataset.view = a.kind === "webview" ? "focalors" : "dm-" + a.id;
  btn.innerHTML =
    '<span class="dot" title="Status unknown — relay not connected"></span>' +
    "<span>" + a.name + '<span class="role">' + a.role + "</span></span>";
  agentList.appendChild(btn);

  if (a.kind === "hermes") {
    const sec = document.createElement("section");
    sec.className = "view";
    sec.id = "view-dm-" + a.id;
    sec.innerHTML =
      '<div class="view-head">' + a.name +
      ' <span class="view-sub">DM · ' + a.role + "</span></div>" +
      '<div class="messages"><div class="empty-note">Relay not connected — ' +
      "DMs with " + a.name + " will appear here once Hermes is live.</div></div>" +
      '<div class="composer"><input type="text" disabled placeholder="Message ' +
      a.name + ' (relay not connected)">' +
      "<button disabled>Send</button></div>";
    content.appendChild(sec);
  }
}

// ---------- view switching ----------
function focalorsRect() {
  const r = document.getElementById("focalors-slot").getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

async function syncFocalors() {
  if (!invoke) return; // opened in a plain browser, not the Tauri app
  try {
    await invoke("focalors_show", focalorsRect());
    focalorsCreated = true;
  } catch (e) {
    console.warn("focalors_show failed:", e);
  }
}

async function hideFocalors() {
  if (!invoke || !focalorsCreated) return;
  try { await invoke("focalors_hide"); } catch (e) { /* ignore */ }
}

function showView(name) {
  activeView = name;
  document.querySelectorAll(".side-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.view === name);
  });
  document.querySelectorAll(".view").forEach((el) => {
    el.classList.toggle("active", el.id === "view-" + name);
  });
  if (name === "focalors") {
    // The child webview is a native layer above the DOM: reposition it
    // after the new view's layout settles (rAF), and on every resize.
    requestAnimationFrame(syncFocalors);
  } else {
    hideFocalors();
  }
}

document.querySelectorAll(".side-item").forEach((el) => {
  el.addEventListener("click", () => showView(el.dataset.view));
});

let resizeTimer = null;
window.addEventListener("resize", () => {
  if (activeView !== "focalors") return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(syncFocalors, 80);
});

// ---------- titlebar (frameless window) ----------
if (tauri && tauri.window) {
  const win = tauri.window.getCurrentWindow();
  document.getElementById("tb-min").addEventListener("click", () => win.minimize());
  document.getElementById("tb-max").addEventListener("click", () => win.toggleMaximize());
  // Titlebar close triggers CloseRequested in Rust -> hide to tray.
  document.getElementById("tb-close").addEventListener("click", () => win.close());
}
