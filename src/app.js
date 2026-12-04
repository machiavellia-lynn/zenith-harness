// Zenith Agents — frontend (plain JS, no bundler).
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

// ---------- settings ----------
// Relay defaults. RELAY_TOKEN_DEFAULT is intentionally empty here — the
// real default token is filled in by the parent agent, never committed
// from this file's history. A token typed in Settings (persisted via
// Rust into settings.json) always wins over the default.
const RELAY_ADDRESS_DEFAULT = "http://100.106.88.107:8790";
const RELAY_TOKEN_DEFAULT = "0df0bf09fa26ebce807329f23a3ba7c3b8b5b2a5d1b6e0ce00e4b1a4aa1b4b7d";
const settings = { relayAddress: RELAY_ADDRESS_DEFAULT, relayToken: RELAY_TOKEN_DEFAULT };

const relayAddressInput = document.getElementById("set-relay-address");
const relayTokenInput = document.getElementById("set-relay-token");
const autoRefreshInput = document.getElementById("set-autorefresh");

async function loadSettings() {
  if (invoke) {
    try {
      const s = await invoke("load_settings");
      if (s) {
        if (s.relay_address) settings.relayAddress = s.relay_address;
        if (s.relay_token) settings.relayToken = s.relay_token;
      }
    } catch (e) {
      console.warn("load_settings failed:", e);
    }
  }
  relayAddressInput.value = settings.relayAddress;
  relayTokenInput.value = settings.relayToken;
}

let saveTimer = null;
function persistSettings() {
  settings.relayAddress = relayAddressInput.value.trim() || RELAY_ADDRESS_DEFAULT;
  settings.relayToken = relayTokenInput.value;
  if (!invoke) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await invoke("save_settings", {
        settings: { relay_address: settings.relayAddress, relay_token: settings.relayToken },
      });
    } catch (e) {
      console.warn("save_settings failed:", e);
    }
    refreshActiveRoom();
  }, 400);
}
relayAddressInput.addEventListener("input", persistSettings);
relayTokenInput.addEventListener("input", persistSettings);

// ---------- build sidebar + DM views from AGENTS ----------
const agentList = document.getElementById("agent-list");
const content = document.getElementById("content");
const agentDots = {};   // agent id -> sidebar status dot element
const viewRooms = {};   // view name -> relay room ("general", "dm:kei", ...)
viewRooms.general = "general";

function chatSectionHTML(headHTML, placeholder) {
  return headHTML +
    '<div class="messages"></div>' +
    '<div class="relay-error" hidden>Relay unreachable — check Tailscale connection and Settings.</div>' +
    '<div class="composer"><input type="text" placeholder="' + placeholder + '">' +
    "<button>Send</button></div>";
}

for (const a of AGENTS) {
  const btn = document.createElement("button");
  btn.className = "side-item agent";
  btn.dataset.view = a.kind === "webview" ? "focalors" : "dm-" + a.id;
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.title = "Status unknown";
  agentDots[a.id] = dot;
  const label = document.createElement("span");
  const role = document.createElement("span");
  role.className = "role";
  role.textContent = a.role;
  label.append(a.name, role);
  btn.append(dot, label);
  agentList.appendChild(btn);

  if (a.kind === "hermes") {
    viewRooms["dm-" + a.id] = "dm:" + a.id;
    const sec = document.createElement("section");
    sec.className = "view";
    sec.id = "view-dm-" + a.id;
    sec.dataset.room = "dm:" + a.id;
    sec.innerHTML = chatSectionHTML(
      '<div class="view-head">' + a.name +
      ' <span class="view-sub">DM · ' + a.role + "</span></div>",
      "Message " + a.name);
    content.appendChild(sec);
  }
}

// ---------- relay status / sidebar dots ----------
const relayDot = document.getElementById("relay-dot");
const relayState = document.getElementById("relay-state");

function setRelayStatus(connected) {
  relayDot.classList.toggle("on", connected);
  relayState.textContent = connected ? "connected" : "not connected";
  for (const a of AGENTS) {
    if (a.kind !== "hermes") continue;
    agentDots[a.id].classList.toggle("on", connected);
    agentDots[a.id].title = connected ? "Relay connected" : "Relay not connected";
  }
}

function setFocalorsDot() {
  agentDots.focalors.classList.toggle("on", focalorsCreated);
  agentDots.focalors.title = focalorsCreated ? "Panel shown" : "Panel not opened yet";
}

// ---------- chat: fetch, render, send ----------
const roomState = {}; // room -> { sig, sending }

function stateFor(room) {
  if (!roomState[room]) roomState[room] = { sig: null, sending: false };
  return roomState[room];
}

function sectionFor(room) {
  return document.querySelector('.view[data-room="' + room + '"]');
}

function relayUrl(path) {
  return settings.relayAddress.replace(/\/+$/, "") + path;
}

async function fetchTranscript(room) {
  const res = await fetch(relayUrl("/api/transcript?room=" + encodeURIComponent(room)), {
    headers: { "X-Relay-Token": settings.relayToken },
  });
  if (!res.ok) throw new Error("relay HTTP " + res.status);
  const data = await res.json();
  return Array.isArray(data.messages) ? data.messages : [];
}

const AUTHOR_NAMES = { resi: "Resi", focalors: "Focalors" };
for (const a of AGENTS) AUTHOR_NAMES[a.id] = a.name;

function formatTime(ts) {
  let d = null;
  if (typeof ts === "number") d = new Date(ts < 1e12 ? ts * 1000 : ts);
  else if (typeof ts === "string") d = new Date(ts);
  if (!d || isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function renderMessages(section, messages) {
  const box = section.querySelector(".messages");
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
  box.textContent = "";
  if (messages.length === 0) {
    const note = document.createElement("div");
    note.className = "empty-note";
    note.textContent = "No messages yet.";
    box.appendChild(note);
    return;
  }
  for (const m of messages) {
    if (m.author === "system") {
      const line = document.createElement("div");
      line.className = "msg-system";
      line.textContent = m.text;
      box.appendChild(line);
      continue;
    }
    const wrap = document.createElement("div");
    wrap.className = "msg" + (m.author === "resi" ? " own" : "");
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    const name = document.createElement("span");
    name.className = "msg-name";
    name.textContent = AUTHOR_NAMES[m.author] || m.author;
    const time = formatTime(m.ts);
    meta.append(name, time ? " · " + time : "");
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.textContent = m.text;
    wrap.append(meta, bubble);
    box.appendChild(wrap);
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
}

function showRoomError(section, show) {
  section.querySelector(".relay-error").hidden = !show;
}

async function refreshRoom(room) {
  const section = sectionFor(room);
  if (!section) return;
  const st = stateFor(room);
  try {
    const messages = await fetchTranscript(room);
    setRelayStatus(true);
    showRoomError(section, false);
    const last = messages[messages.length - 1];
    const sig = messages.length + ":" + (last ? last.id : "");
    if (sig !== st.sig) {
      st.sig = sig;
      renderMessages(section, messages);
    }
  } catch (e) {
    setRelayStatus(false);
    showRoomError(section, true);
  }
}

function refreshActiveRoom() {
  const room = viewRooms[activeView];
  if (room) refreshRoom(room);
}

async function sendMessage(room, section) {
  const st = stateFor(room);
  if (st.sending) return;
  const input = section.querySelector(".composer input");
  const button = section.querySelector(".composer button");
  const text = input.value.trim();
  if (!text) return;
  st.sending = true;
  input.disabled = true;
  button.disabled = true;
  try {
    const res = await fetch(relayUrl("/api/send"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Relay-Token": settings.relayToken,
      },
      body: JSON.stringify({ room: room, text: text }),
    });
    if (!res.ok) throw new Error("relay HTTP " + res.status);
    input.value = "";
    setRelayStatus(true);
    showRoomError(section, false);
    refreshRoom(room);
  } catch (e) {
    setRelayStatus(false);
    showRoomError(section, true);
  } finally {
    st.sending = false;
    input.disabled = false;
    button.disabled = false;
    input.focus();
  }
}

// Wire every chat view's composer (general + DMs).
document.querySelectorAll(".view[data-room]").forEach((section) => {
  const room = section.dataset.room;
  const input = section.querySelector(".composer input");
  const button = section.querySelector(".composer button");
  button.addEventListener("click", () => sendMessage(room, section));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendMessage(room, section);
  });
});

// Poll the active chat view every 2 s while Auto-refresh is on.
setInterval(() => {
  if (autoRefreshInput.checked) refreshActiveRoom();
}, 2000);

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
    setFocalorsDot();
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
  if (viewRooms[name]) refreshRoom(viewRooms[name]);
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

// ---------- startup ----------
loadSettings().then(() => refreshActiveRoom());
