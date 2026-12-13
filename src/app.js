// Zenith Harness — desktop client (plain JS, no bundler).
//
// Ported from the live web client. Unlike web mode (same origin), the
// desktop app talks to a configurable relay base URL, defaulting to
// the Tailscale relay. The token is entered by the user on first run
// and stored in localStorage; no credential is embedded in this code.
// The agent list comes ONLY from GET /api/agents.

"use strict";

// ---------- settings (localStorage) ----------
const LS_KEY = "za-settings";
const DEFAULT_RELAY = "http://100.106.88.107:8790";
let settings = { token: "", notify: false, relayAddress: DEFAULT_RELAY };
try {
  const raw = localStorage.getItem(LS_KEY);
  if (raw) settings = Object.assign(settings, JSON.parse(raw));
} catch (e) { /* fresh start */ }

function saveSettings() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
}

function relayBase() {
  const raw = (settings.relayAddress || DEFAULT_RELAY).trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(raw) ? raw : DEFAULT_RELAY;
}
// Relay-relative asset paths (avatars) must resolve against the relay,
// not the local app origin.
function relayUrl(u) {
  if (!u) return u;
  return u.charAt(0) === "/" ? relayBase() + u : u;
}

// ---------- collapsible sidebar sections ----------
// State persists per section in localStorage; the label rows and
// section bodies are static HTML, so collapse survives the sidebar
// rebuilds on every poll — applySectionStates() re-asserts it.
const LS_SECTIONS_KEY = "za-collapsed-sections";
let collapsedSections = {};
try {
  const rawSec = localStorage.getItem(LS_SECTIONS_KEY);
  if (rawSec) collapsedSections = JSON.parse(rawSec) || {};
} catch (e) { collapsedSections = {}; }

function isSectionCollapsed(id) { return !!collapsedSections[id]; }
function saveCollapsedSections() {
  try { localStorage.setItem(LS_SECTIONS_KEY, JSON.stringify(collapsedSections)); } catch (e) { /* ignore */ }
}

function sectionBodyEl(id) {
  return document.querySelector('.side-section-body[data-section-body="' + id + '"]');
}
function sectionRooms(id) {
  if (id === "rooms") return allRooms().filter((r) => r === "general" || r.indexOf("room:") === 0);
  if (id === "agents") return agents.map((a) => "dm:" + a.id);
  return [];
}

// Aggregate unread on collapsed labels + a subtle active hint when
// the open view lives inside a collapsed section.
function updateSectionAggregates() {
  document.querySelectorAll(".side-label-row[data-section]").forEach((row) => {
    const id = row.dataset.section;
    const collapsed = isSectionCollapsed(id);
    const agg = row.querySelector(".side-agg");
    if (agg) {
      let total = 0;
      for (const room of sectionRooms(id)) total += stateFor(room).unread || 0;
      agg.hidden = !(collapsed && total > 0);
      agg.textContent = total > 99 ? "99+" : String(total);
    }
    const body = sectionBodyEl(id);
    const hasActive = !!(body && body.querySelector(".side-item.active"));
    row.classList.toggle("has-active", collapsed && hasActive);
  });
}

function paintSectionRow(row, collapsed) {
  row.classList.toggle("collapsed", collapsed);
  row.setAttribute("aria-expanded", collapsed ? "false" : "true");
  const chev = row.querySelector(".side-chev");
  if (chev) chev.textContent = collapsed ? "▸" : "▾";
}

// Instantly put a section body into its end state (page load, poll
// rebuilds). Cancels any in-flight toggle animation on that body.
function snapSectionBody(body, collapsed) {
  if (!body) return;
  body._secAnim = (body._secAnim || 0) + 1;
  body.classList.remove("sec-anim");
  body.style.height = "";
  body.style.opacity = "";
  body.hidden = collapsed;
}

function applySectionStates() {
  document.querySelectorAll(".side-label-row[data-section]").forEach((row) => {
    const collapsed = isSectionCollapsed(row.dataset.section);
    paintSectionRow(row, collapsed);
    snapSectionBody(sectionBodyEl(row.dataset.section), collapsed);
  });
  updateSectionAggregates();
}

// Animated height/opacity transition for USER toggles (200 ms
// ease-out via .sec-anim). The [hidden] attribute remains the end
// state: expanding unhides first and grows 0 -> natural height;
// collapsing shrinks to 0 and only then hides. A per-body token
// keeps rapid double toggles / poll snaps from racing the timeout.
function animateSectionBody(body, collapsed) {
  if (!body) return;
  const token = (body._secAnim || 0) + 1;
  body._secAnim = token;
  const finish = () => {
    if (body._secAnim !== token) return;
    body.classList.remove("sec-anim");
    body.style.height = "";
    body.style.opacity = "";
    body.hidden = collapsed;
  };
  if (collapsed) {
    const h = body.scrollHeight;
    body.classList.add("sec-anim");
    body.style.height = h + "px";
    body.style.opacity = "1";
    void body.offsetHeight; // reflow: give the transition a start value
    body.style.height = "0px";
    body.style.opacity = "0";
  } else {
    body.hidden = false;
    const h = body.scrollHeight;
    body.classList.add("sec-anim");
    body.style.height = "0px";
    body.style.opacity = "0";
    void body.offsetHeight;
    body.style.height = h + "px";
    body.style.opacity = "1";
  }
  setTimeout(finish, 210);
}

function toggleSection(id) {
  if (collapsedSections[id]) delete collapsedSections[id];
  else collapsedSections[id] = true;
  saveCollapsedSections();
  const collapsed = isSectionCollapsed(id);
  const row = document.querySelector('.side-label-row[data-section="' + id + '"]');
  if (row) paintSectionRow(row, collapsed);
  updateSectionAggregates();
  const body = sectionBodyEl(id);
  if (!body || reducedMotion) { snapSectionBody(body, collapsed); return; }
  animateSectionBody(body, collapsed);
}

function wireSectionToggles() {
  document.querySelectorAll(".side-label-row[data-section]").forEach((row) => {
    row.addEventListener("click", (e) => {
      if (e.target.closest("button")) return; // inner controls (e.g. + create room)
      toggleSection(row.dataset.section);
    });
    row.addEventListener("keydown", (e) => {
      if (e.target !== row) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggleSection(row.dataset.section);
      }
    });
  });
}

// ---------- API ----------
async function api(path, opts, tokenOverride) {
  opts = opts || {};
  const headers = Object.assign({}, opts.headers || {});
  headers["X-Relay-Token"] = tokenOverride !== undefined ? tokenOverride : settings.token;
  if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const res = await fetch(relayBase() + path, Object.assign({}, opts, { headers }));
  return res;
}

async function apiJson(path, opts, tokenOverride) {
  const res = await api(path, opts, tokenOverride);
  if (!res.ok) throw new Error("relay HTTP " + res.status);
  return res.json();
}

// ---------- relay status pill ----------
const relayLed = document.getElementById("relay-led");
const relayPillText = document.getElementById("relay-pill-text");
function setRelayPill(state) {
  relayLed.className = "led" + (state === "ok" ? " on" : state === "warn" ? " warn" : state === "off" ? " off" : "");
  relayPillText.textContent =
    state === "ok" ? "RELAY CONNECTED" :
    state === "warn" ? "RELAY: NO TOKEN" :
    state === "off" ? "RELAY OFFLINE" : "RELAY …";
}

// ---------- toasts ----------
function toast(msg, isErr) {
  const box = document.getElementById("toasts");
  const el = document.createElement("div");
  el.className = "toast" + (isErr ? " err" : "");
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

// ---------- agents registry (from the API only) ----------
let agents = [];
let agentsSig = "";
// Resi's own avatar URL ("" = not set, render the "Y" initial). Comes
// from the relay with GET /api/agents; set from Settings → Profile.
let ownerAvatar = "";
const FALLBACK_COLORS = ["#b4a3e8", "#5aa2ff", "#b48cff", "#3ec6b8", "#e06c5f", "#7ac74f", "#e88bb0", "#8a93a5"];

function agentById(id) { return agents.find((a) => a.id === id) || null; }
function agentColor(a) {
  if (!a) return "#8a93a5";
  if (a.color) return a.color;
  let h = 0;
  for (const c of a.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return FALLBACK_COLORS[h % FALLBACK_COLORS.length];
}
function isPanelAgent(a) { return !!(a && a.panel && a.panel_url); }

function avatarEl(a, sizeClass) {
  const el = document.createElement("span");
  el.className = "avatar" + (sizeClass ? " " + sizeClass : "");
  if (a && a.avatar) {
    const img = document.createElement("img");
    img.src = relayUrl(a.avatar);
    img.alt = "";
    img.onerror = () => { el.textContent = (a.name || "?").charAt(0).toUpperCase(); el.style.background = agentColor(a); img.remove(); };
    el.appendChild(img);
  } else {
    el.style.background = agentColor(a);
    el.textContent = a ? (a.name || "?").charAt(0).toUpperCase() : "?";
  }
  return el;
}

async function loadAgents() {
  const data = await apiJson("/api/agents");
  const list = Array.isArray(data.agents) ? data.agents : [];
  agents = list;
  agentsSig = JSON.stringify(list);
  ownerAvatar = data.owner_avatar || "";
  renderOwnerAvatar();
  return list;
}

// The pseudo-agent object for Resi's own messages: his uploaded
// picture when set, the grey "Y" initial otherwise.
function ownerAvatarObj() {
  return { name: "You", color: "#9aa3b2", avatar: ownerAvatar };
}

// ---------- agent skills (from the relay, which reads Hermes live) ----------
// Fetched lazily per agent and cached for the session: skillsData[id] is
// undefined until the first fetch resolves.
const skillsPromises = {};
const skillsData = {};
function fetchSkills(agentId) {
  if (!skillsPromises[agentId]) {
    skillsPromises[agentId] = apiJson("/api/agents/" + encodeURIComponent(agentId) + "/skills")
      .then((d) => {
        skillsData[agentId] = { skills: Array.isArray(d.skills) ? d.skills : [], note: d.note || "" };
        return skillsData[agentId];
      })
      .catch(() => {
        skillsData[agentId] = { skills: [], note: "" };
        return skillsData[agentId];
      });
  }
  return skillsPromises[agentId];
}

// ---------- rooms / transcript state ----------
const roomState = {}; // room -> {messages, sig, seenId, unread, fetched}
function stateFor(room) {
  if (!roomState[room]) roomState[room] = { messages: [], sig: null, seenId: undefined, unread: 0, fetched: false, renderedIds: new Set(), streamedIds: new Set(), streamSince: {}, primed: false };
  return roomState[room];
}
function allRooms() {
  const rooms = ["general"];
  for (const a of agents) rooms.push("dm:" + a.id);
  for (const r of customRooms) rooms.push("room:" + r.slug);
  return rooms;
}

function formatTime(ts) {
  let d = null;
  if (typeof ts === "number") d = new Date(ts < 1e12 ? ts * 1000 : ts);
  else if (typeof ts === "string") d = new Date(ts);
  if (!d || isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function authorName(author) {
  if (author === "resi") return "You";
  const a = agentById(author);
  return a ? a.name : author;
}
function authorColor(author) {
  if (author === "resi") return "#9aa3b2";
  return agentColor(agentById(author));
}

// ---------- view management ----------
let activeView = "general"; // "general" | "dm-<id>" | "settings"
const content = document.getElementById("content");

function roomForView(view) {
  if (view === "general") return "general";
  if (view.indexOf("dm-") === 0) return "dm:" + view.slice(3);
  if (view.indexOf("room-") === 0) return "room:" + view.slice(5);
  return null;
}
function viewForRoom(room) {
  if (room === "general") return "general";
  if (room.indexOf("dm:") === 0) return "dm-" + room.slice(3);
  if (room.indexOf("room:") === 0) return "room-" + room.slice(5);
  return null;
}

function showView(name) {
  if (name === "settings") { openSettings(); return; }
  activeView = name;
  document.querySelectorAll(".side-item[data-view]").forEach((el) => {
    el.classList.toggle("active", el.dataset.view === name);
  });
  if (name !== "embed") {
    document.querySelectorAll(".embed-item").forEach((el) => el.classList.remove("active"));
  }
  document.querySelectorAll("#content .view").forEach((el) => {
    el.classList.toggle("active", el.id === "view-" + name);
  });
  if (name === "files") loadLibrary();
  if (name === "activity") loadActivity();
  if (name === "tasks") loadTasks();
  if (name === "council") refreshCouncil();
  const room = roomForView(name);
  if (room) {
    const st = stateFor(room);
    if (st.messages.length) st.seenId = st.messages[st.messages.length - 1].id;
    st.unread = 0;
    updateSidebarRow(room);
    refreshRoom(room);
    if (name.indexOf("dm-") === 0) refreshSessionBar(name.slice(3));
  }
  updateSectionAggregates();
}

// ---------- external embeds (CODING AGENTS + AI CHAT sidebar sections) ----------
// Third-party web apps, shown in the sidebar under their own sections.
// In the desktop app these open as native child webviews (one per
// embed, each with its own persistent login). In a browser the sites
// send framing headers and refuse to be iframed, so web mode shows
// the fallback panel in #view-embed: a note plus "Open in new tab".
// NOTE: antigravity.google is a marketing/landing page for Google's
// desktop Antigravity products — there is no web app behind it; the
// entry stays because the owner asked for it.
const EMBEDS = [
  { id: "antigravity", name: "Antigravity", section: "coding", url: "https://antigravity.google", color: "#8ab4f8", icon: "logos/antigravity.svg" },
  { id: "claude-code", name: "Claude Code", section: "coding", url: "https://claude.ai/code", color: "#d97757", icon: "logos/claude-code.svg" },
  { id: "chatgpt", name: "ChatGPT", section: "ai", url: "https://chatgpt.com", color: "#74aa9c", icon: "logos/chatgpt.svg" },
  { id: "gemini", name: "Gemini", section: "ai", url: "https://gemini.google.com", color: "#7ba7f0", icon: "logos/gemini.png" },
  { id: "claude", name: "Claude", section: "ai", url: "https://claude.ai", color: "#e0a184", icon: "logos/claude.svg" },
];
let currentEmbed = null;
function embedById(id) { return EMBEDS.find((e) => e.id === id) || null; }

function buildEmbeds() {
  const coding = document.getElementById("coding-list");
  const ai = document.getElementById("ai-list");
  if (!coding || !ai) return;
  coding.textContent = "";
  ai.textContent = "";
  for (const e of EMBEDS) {
    const btn = document.createElement("button");
    btn.className = "side-item embed-item";
    btn.dataset.embed = e.id;
    // Real brand logo (local file, served by the relay) in the icon
    // slot; if it fails to load, fall back to the colored initial.
    const av = document.createElement("span");
    av.className = "embed-avatar";
    const logo = document.createElement("img");
    logo.className = "embed-logo";
    logo.src = e.icon;
    logo.alt = "";
    logo.onerror = () => {
      const fb = avatarEl({ name: e.name, color: e.color, avatar: "" }, "sm");
      av.replaceWith(fb);
    };
    av.appendChild(logo);
    const main = document.createElement("span");
    main.className = "side-main";
    const nmRow = document.createElement("span");
    nmRow.className = "side-name";
    const nm = document.createElement("span");
    nm.className = "nm";
    nm.textContent = e.name;
    nmRow.appendChild(nm);
    const prev = document.createElement("span");
    prev.className = "side-preview";
    prev.textContent = e.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
    main.append(nmRow, prev);
    btn.append(av, main);
    btn.addEventListener("click", () => selectEmbed(e.id));
    (e.section === "coding" ? coding : ai).appendChild(btn);
  }
}

function selectEmbed(id) {
  const e = embedById(id);
  if (!e) return;
  currentEmbed = id;
  activeView = "embed";
  document.querySelectorAll(".side-item[data-view]").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".embed-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.embed === id);
  });
  document.querySelectorAll("#content .view").forEach((el) => {
    el.classList.toggle("active", el.id === "view-embed");
  });
  const title = document.getElementById("embed-title");
  if (title) title.textContent = e.name;
  const bigLogo = document.getElementById("embed-logo-big");
  if (bigLogo) { bigLogo.src = e.icon; bigLogo.hidden = false; }
  const pathEl = document.getElementById("embed-path");
  if (pathEl) pathEl.textContent = e.url;
  const note = document.getElementById("embed-note");
  if (note) note.hidden = false;
  const frame = document.getElementById("embed-frame");
  if (frame && frame.dataset.embed !== id) {
    frame.dataset.embed = id;
    frame.src = e.url;
  }
  const open = document.getElementById("embed-open");
  if (open) open.onclick = () => window.open(e.url, "_blank", "noopener");
  updateSectionAggregates();
}

// ---------- sidebar ----------
const roomListEl = document.getElementById("room-list");
const agentListEl = document.getElementById("agent-list");
const sideRows = {}; // room -> {root, previewEl, timeEl, badgeEl, dotEl}

function buildSidebar() {
  roomListEl.textContent = "";
  agentListEl.textContent = "";
  for (const k of Object.keys(sideRows)) delete sideRows[k];

  // #general room row
  const g = document.createElement("button");
  g.className = "side-item";
  g.dataset.view = "general";
  const gh = document.createElement("span");
  gh.className = "hash-avatar";
  gh.textContent = "#";
  const gMain = document.createElement("span");
  gMain.className = "side-main";
  const gName = document.createElement("span");
  gName.className = "side-name";
  const gNm = document.createElement("span");
  gNm.className = "nm";
  gNm.textContent = "general";
  const gDot = document.createElement("span");
  gDot.className = "led";
  gName.append(gNm, gDot);
  const gPrev = document.createElement("span");
  gPrev.className = "side-preview";
  gPrev.textContent = "all agents in one room";
  gMain.append(gName, gPrev);
  const gRight = document.createElement("span");
  gRight.className = "side-right";
  const gTime = document.createElement("span");
  gTime.className = "side-time";
  const gBadge = document.createElement("span");
  gBadge.className = "badge";
  gBadge.hidden = true;
  gRight.append(gTime, gBadge);
  g.append(gh, gMain, gRight);
  g.addEventListener("click", () => showView("general"));
  roomListEl.appendChild(g);
  sideRows.general = { root: g, previewEl: gPrev, timeEl: gTime, badgeEl: gBadge, dotEl: gDot };

  for (const r of customRooms) {
    const room = "room:" + r.slug;
    const btn = document.createElement("button");
    btn.className = "side-item";
    btn.dataset.view = "room-" + r.slug;
    const gh2 = document.createElement("span"); gh2.className = "hash-avatar"; gh2.textContent = "#";
    const main = document.createElement("span"); main.className = "side-main";
    const nmRow = document.createElement("span"); nmRow.className = "side-name";
    const nm = document.createElement("span"); nm.className = "nm"; nm.textContent = r.name;
    const dot = document.createElement("span"); dot.className = "led";
    nmRow.append(nm, dot);
    const prev = document.createElement("span"); prev.className = "side-preview"; prev.textContent = memberAgents(r).map((a) => a.name).join(", ");
    main.append(nmRow, prev);
    const right = document.createElement("span"); right.className = "side-right";
    const time = document.createElement("span"); time.className = "side-time";
    const badge = document.createElement("span"); badge.className = "badge"; badge.hidden = true;
    right.append(time, badge);
    btn.append(gh2, main, right);
    btn.addEventListener("click", () => showView("room-" + r.slug));
    roomListEl.appendChild(btn);
    sideRows[room] = { root: btn, previewEl: prev, timeEl: time, badgeEl: badge, dotEl: dot };
  }

  for (const a of agents) {
    const room = "dm:" + a.id;
    const btn = document.createElement("button");
    btn.className = "side-item";
    btn.dataset.view = "dm-" + a.id;
    const av = avatarEl(a, "sm");
    const main = document.createElement("span");
    main.className = "side-main";
    const nmRow = document.createElement("span");
    nmRow.className = "side-name";
    const nm = document.createElement("span");
    nm.className = "nm";
    nm.textContent = a.name;
    const dot = document.createElement("span");
    dot.className = "led";
    nmRow.append(nm, dot);
    const prev = document.createElement("span");
    prev.className = "side-preview";
    prev.textContent = a.role || a.type || "";
    main.append(nmRow, prev);
    const right = document.createElement("span");
    right.className = "side-right";
    const time = document.createElement("span");
    time.className = "side-time";
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.hidden = true;
    right.append(time, badge);
    btn.append(av, main, right);
    btn.addEventListener("click", () => showView("dm-" + a.id));
    agentListEl.appendChild(btn);
    sideRows[room] = { root: btn, previewEl: prev, timeEl: time, badgeEl: badge, dotEl: dot };
  }
  // restore active highlight
  document.querySelectorAll(".side-item[data-view]").forEach((el) => {
    el.classList.toggle("active", el.dataset.view === activeView);
  });
  applySectionStates();
  decorateChatHeads();
  updateDots(relayUp);
}

function updateSidebarRow(room) {
  const row = sideRows[room];
  if (!row) return;
  const st = stateFor(room);
  const msgs = st.messages;
  if (msgs.length) {
    const last = msgs[msgs.length - 1];
    const lastText = last.text || (last.attachments && last.attachments.length
      ? "[file] " + last.attachments[0].name : "");
    row.previewEl.textContent = last.author === "system" ? last.text
      : (last.author === "resi" ? "You: " : authorName(last.author) + ": ") + lastText;
    row.timeEl.textContent = formatTime(last.ts);
  }
  row.badgeEl.hidden = st.unread <= 0;
  row.badgeEl.textContent = st.unread > 99 ? "99+" : String(st.unread);
  updateSectionAggregates();
}

function updateSidebarAll() {
  for (const room of allRooms()) updateSidebarRow(room);
}

function updateDots(relayUp) {
  for (const room of Object.keys(sideRows)) {
    const dot = sideRows[room].dotEl;
    if (!dot) continue;
    if (room.startsWith("dm:")) {
      // Per-agent presence is evidence-based (health from the relay):
      // green only when the agent's last word is a real reply, red
      // when its last word is a dispatch failure, hollow when it has
      // never been tested. The old dot just mirrored the relay
      // connection for every agent, which lied.
      const a = agents.find((x) => x.id === room.slice(3));
      const h = (a && a.health && a.health.state) || "unknown";
      dot.className = "led" + (h === "ok" ? " on" : h === "fail" ? " fail" : " idle");
      dot.title = h === "ok" ? "Online — replying" : h === "fail" ? "Last reply failed" : "Not tested yet";
    } else {
      dot.className = "led" + (relayUp ? " on" : " off");
      dot.title = "";
    }
  }
}

// Antigravity-style empty state: Lumi mark, greeting, starter
// suggestions that fill the composer (never auto-send).
function emptyHero(section, room) {
  const hero = document.createElement("div");
  hero.className = "empty-hero";
  const img = document.createElement("img");
  img.className = "empty-logo";
  img.src = "brand/lumi-loader-harness.webp";
  img.alt = "";
  img.onerror = () => { img.onerror = null; img.src = "brand/logo-fox.png"; };
  const title = document.createElement("div");
  title.className = "empty-title";
  title.textContent = "Good to see you, Resi. What's next?";
  const sub = document.createElement("div");
  sub.className = "empty-sub";
  let sugs = [];
  if (room === "general") {
    sub.textContent = "Everyone is here — tag an agent, or ask @all.";
    sugs = ["@all hello — one line each", "@luna what can you do?", "@kei what are you working on?"];
  } else if (room.indexOf("dm:") === 0) {
    const a = agentById(room.slice(3));
    sub.textContent = "Start a conversation with " + (a ? a.name : "this agent") + ".";
    sugs = room === "dm:focalors"
      ? ["hello — what should we work on?", "catch me up on my projects", "what can you do?"]
      : ["hello — introduce yourself in one line", "what can you help me with?", "show me your skills"];
  } else {
    sub.textContent = "This room is empty — say the first word.";
    sugs = ["hello everyone — quick intro round", "what should we work on first?"];
  }
  const list = document.createElement("div");
  list.className = "empty-sugs";
  for (const s of sugs) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "empty-sug";
    b.textContent = s;
    b.addEventListener("click", () => {
      const input = section.querySelector(".composer input");
      if (input) { input.value = s; input.focus(); }
    });
    list.appendChild(b);
  }
  hero.append(img, title, sub, list);
  return hero;
}

// ---------- DM views (built per agent) ----------
function chatInnerHTML(placeholder) {
  return '<div class="messages"></div>' +
    '<div class="thinking-zone"></div>' +
    '<div class="relay-error" hidden>Relay unreachable — check your connection and the token in Settings.</div>' +
    '<div class="reply-hint"></div>' +
    '<div class="quote-bar" hidden></div>' +
    '<div class="edit-bar" hidden></div>' +
    '<div class="staged-zone"></div>' +
    '<div class="composer">' + '<div class="rec-bar" hidden><span class="rec-dot"></span><span class="rec-time">0:00</span><span class="rec-hint">Recording voice…</span><span class="rec-spacer"></span><button class="rec-cancel" type="button">Cancel</button><button class="rec-send" type="button">Send voice</button></div>' + '<div class="composer-box">' +
    '<button class="clip-btn attach-btn" type="button" title="Attach a file"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l8.57-8.57A4 4 0 1118 8.84l-8.59 8.57a2 2 0 01-2.83-2.83l8.49-8.48"/></svg></button>' +
    '<input type="text" placeholder="' + placeholder + '" autocomplete="off">' +
    '<button class="mic-btn" type="button" title="Record a voice message"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg></button>' +
    "</div><button>Send</button>" +
    '<div class="mention-menu" hidden></div></div>';
}

function buildViews() {
  // drop old DM sections
  content.querySelectorAll(".view[data-dm]").forEach((el) => el.remove());
  for (const a of agents) {
    const sec = document.createElement("section");
    sec.className = "view";
    sec.id = "view-dm-" + a.id;
    sec.dataset.room = "dm:" + a.id;
    sec.dataset.dm = a.id;

    const head = document.createElement("div");
    head.className = "view-head";
    const title = document.createElement("span");
    title.className = "view-title";
    title.appendChild(avatarEl(a, "sm"));
    const tn = document.createElement("span");
    tn.textContent = a.name;
    title.appendChild(tn);
    title.classList.add("clickable");
    title.title = "View profile";
    title.addEventListener("click", () => toggleProfilePanel(sec, a));
    const path = document.createElement("span");
    path.className = "view-sub";
    path.textContent = a.role || transportLabel(a);
    head.append(title, path);

    if (isPanelAgent(a)) {
      const tabs = document.createElement("span");
      tabs.className = "view-tabs";
      const tDm = document.createElement("button");
      tDm.className = "view-tab active";
      tDm.textContent = "DM";
      const tPanel = document.createElement("button");
      tPanel.className = "view-tab";
      tPanel.textContent = "PANEL";
      tabs.append(tDm, tPanel);
      head.appendChild(tabs);
      tDm.addEventListener("click", () => switchAgentTab(sec, a, "dm"));
      tPanel.addEventListener("click", () => switchAgentTab(sec, a, "panel"));
    }
    sec.appendChild(head);

    sec.appendChild(sessionBarHTML(sec, a));

    const prof = document.createElement("div");
    prof.className = "profile-panel";
    prof.hidden = true;
    sec.appendChild(prof);

    const chatZone = document.createElement("div");
    chatZone.className = "chat-zone";
    chatZone.style.display = "contents";
    chatZone.innerHTML = chatInnerHTML("message " + a.name);
    sec.appendChild(chatZone);

    if (isPanelAgent(a)) {
      const wrap = document.createElement("div");
      wrap.className = "panel-wrap";
      const note = document.createElement("div");
      note.className = "panel-note";
      const nTxt = document.createElement("span");
      // NOTE: some sites (e.g. muse.ai) send X-Frame-Options / CSP
      // frame-ancestors and refuse to be iframed — the panel then stays
      // blank in a browser. That is expected on web; the desktop app
      // shows this panel in a native webview instead.
      nTxt.textContent = "This panel can't be embedded in a browser — it works in the desktop app.";
      const open = document.createElement("button");
      open.textContent = "Open in new tab";
      open.addEventListener("click", () => window.open(a.panel_url, "_blank", "noopener"));
      const dis = document.createElement("button");
      dis.className = "dismiss";
      dis.textContent = "✕";
      dis.title = "Dismiss";
      dis.addEventListener("click", () => { note.hidden = true; });
      note.append(nTxt, open, dis);
      const frame = document.createElement("iframe");
      frame.src = a.panel_url;
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups");
      wrap.append(note, frame);
      sec.appendChild(wrap);
    }

    content.appendChild(sec);
    wireComposer(sec, "dm:" + a.id);
  }
  buildRoomViews();
}

// ---------- agent profile panel (under the DM header) ----------
function renderProfilePanel(prof, a) {
  prof.textContent = "";
  const headRow = document.createElement("div");
  headRow.className = "prof-head";
  headRow.appendChild(avatarEl(a, "lg"));
  const who = document.createElement("div");
  const nm = document.createElement("div");
  nm.className = "prof-name";
  nm.textContent = a.name;
  nm.style.color = agentColor(a);
  const role = document.createElement("div");
  role.className = "prof-role";
  role.textContent = (a.role ? a.role + " · " : "") + transportLabel(a);
  who.append(nm, role);
  headRow.appendChild(who);
  prof.appendChild(headRow);

  const zone = document.createElement("div");
  zone.className = "prof-skills";
  const data = skillsData[a.id];
  if (!data) {
    const load = document.createElement("div");
    load.className = "skill-empty";
    load.textContent = "Loading skills…";
    zone.appendChild(load);
  } else if (!data.skills.length) {
    const empty = document.createElement("div");
    empty.className = "skill-empty";
    empty.textContent = data.note || "No skills listed";
    zone.appendChild(empty);
  } else {
    const label = document.createElement("div");
    label.className = "prof-skills-label";
    label.textContent = "SKILLS · " + data.skills.length;
    zone.appendChild(label);
    for (const s of data.skills) {
      const row = document.createElement("div");
      row.className = "skill-row";
      const sn = document.createElement("span");
      sn.className = "skill-name";
      sn.textContent = s.name;
      const sd = document.createElement("span");
      sd.className = "skill-desc";
      sd.textContent = s.description || "";
      row.append(sn, sd);
      zone.appendChild(row);
    }
  }
  prof.appendChild(zone);
}

async function toggleProfilePanel(sec, a) {
  const prof = sec.querySelector(".profile-panel");
  if (!prof) return;
  if (!prof.hidden) { prof.hidden = true; return; }
  prof.hidden = false;
  renderProfilePanel(prof, a);
  if (!skillsData[a.id]) {
    await fetchSkills(a.id);
    if (!prof.hidden) renderProfilePanel(prof, a);
  }
}

function switchAgentTab(sec, a, tab) {
  const tabs = sec.querySelectorAll(".view-tab");
  tabs.forEach((t, i) => t.classList.toggle("active", (tab === "dm") === (i === 0)));
  const panel = sec.querySelector(".panel-wrap");
  const kids = sec.querySelectorAll(".messages, .thinking-zone, .relay-error, .reply-hint, .quote-bar, .edit-bar, .staged-zone, .composer");
  if (tab === "panel") {
    kids.forEach((k) => { k.style.display = "none"; });
    if (panel) panel.classList.add("active");
  } else {
    kids.forEach((k) => { k.style.display = ""; });
    if (panel) panel.classList.remove("active");
  }
}

// ---------- markdown (agent messages only, XSS-safe) ----------
// Hand-rolled renderer, no external code. The raw text is HTML-escaped
// FIRST and only a small set of transforms runs afterwards, so agent
// output can never inject markup. Code fences / inline code are lifted
// out before the inline transforms and re-inserted as escaped code.
function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function mdInline(escaped) {
  const spans = [];
  let t = escaped.replace(/`([^`\n]+)`/g, (m, c) => {
    spans.push("<code>" + c + "</code>");
    return "\u0000" + (spans.length - 1) + "\u0000";
  });
  t = t.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  t = t.replace(/(^|[^_\w])_([^_\n]+)_/g, "$1<em>$2</em>");
  t = t.replace(/\u0000(\d+)\u0000/g, (m, i) => spans[Number(i)]);
  return t;
}
function renderMarkdown(text) {
  const lines = String(text).split("\n");
  const out = [];
  let i = 0;
  let listType = null;
  const closeList = () => { if (listType) { out.push(listType === "ul" ? "</ul>" : "</ol>"); listType = null; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      closeList();
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++; // closing fence
      out.push('<div class="md-code"><button class="copy-btn" type="button">Copy</button><pre><code>' +
        escapeHtml(buf.join("\n")) + "</code></pre></div>");
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      closeList();
      const lvl = h[1].length;
      out.push("<h" + lvl + ">" + mdInline(escapeHtml(h[2])) + "</h" + lvl + ">");
      i++;
      continue;
    }
    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      const want = ul ? "ul" : "ol";
      if (listType !== want) { closeList(); listType = want; out.push(want === "ul" ? "<ul>" : "<ol>"); }
      out.push("<li>" + mdInline(escapeHtml((ul || ol)[1])) + "</li>");
      i++;
      continue;
    }
    closeList();
    if (line.trim() === "") { i++; continue; }
    const buf = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== "" && !/^```/.test(lines[i]) &&
           !/^#{1,4}\s/.test(lines[i]) && !/^\s*[-*]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i])) {
      buf.push(lines[i]); i++;
    }
    out.push("<p>" + buf.map((l) => mdInline(escapeHtml(l))).join("<br>") + "</p>");
  }
  closeList();
  return out.join("");
}

// ---------- clipboard (with fallback for non-secure contexts) ----------
function copyText(t) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).catch(() => fallbackCopy(t));
  } else {
    fallbackCopy(t);
  }
}
function fallbackCopy(t) {
  const ta = document.createElement("textarea");
  ta.value = t;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); } catch (e) { /* ignore */ }
  ta.remove();
}

// ---------- typewriter reveal for freshly arriving agent replies ----------
// Simulated typing (the relay is one-shot; there is no token stream):
// a NEW agent message types out at ~10 ms/char, capped at ~2.5 s total.
// History and the user's own messages always render instantly, clicking
// a typing bubble completes it, and prefers-reduced-motion disables it.
const reducedMotion = !!(window.matchMedia &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches);
function setBubbleFinal(bubble, m) {
  bubble.classList.add("md");
  bubble.innerHTML = renderMarkdown(m.text);
}
function startTypewriter(bubble, m) {
  const full = m.text;
  bubble.classList.add("typing-now");
  bubble.textContent = "";
  const perTick = Math.max(1, Math.ceil(full.length / 250)); // 250 ticks * 10 ms = 2.5 s cap
  let pos = 0;
  const finish = () => {
    if (bubble._twDone) return;
    bubble._twDone = true;
    clearInterval(timer);
    bubble.classList.remove("typing-now");
    setBubbleFinal(bubble, m);
  };
  const timer = setInterval(() => {
    pos = Math.min(full.length, pos + perTick);
    bubble.textContent = full.slice(0, pos);
    const box = bubble.closest(".messages");
    if (box) box.scrollTop = box.scrollHeight;
    if (pos >= full.length) finish();
  }, 10);
  bubble._twFinish = finish;
  bubble.addEventListener("click", finish);
}

// ---------- attachments ----------
function humanSize(n) {
  if (n === undefined || n === null) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}
async function downloadAttachment(att) {
  try {
    const res = await api("/api/file?stored=" + encodeURIComponent(att.stored));
    if (!res.ok) throw new Error("relay HTTP " + res.status);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = att.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (e) {
    toast("Download failed: " + e.message, true);
  }
}
// Image attachments render INLINE in the chat; everything else gets
// the download chip. Detection is by file extension, double-checked
// against the served blob's content type once fetched.
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp)$/i;
const AUDIO_EXT_RE = /\.(webm|ogg|mp3|m4a|wav|oga)$/i;
function isAudioAttachment(att) {
  return AUDIO_EXT_RE.test(att.name || "") || AUDIO_EXT_RE.test(att.stored || "");
}
// stored -> Promise<object URL> for non-image media (audio playback).
const mediaUrlCache = new Map();
function mediaUrl(att) {
  if (!mediaUrlCache.has(att.stored)) {
    mediaUrlCache.set(att.stored, (async () => {
      const res = await api("/api/file?stored=" + encodeURIComponent(att.stored));
      if (!res.ok) throw new Error("relay HTTP " + res.status);
      const blob = await res.blob();
      return URL.createObjectURL(blob);
    })());
  }
  return mediaUrlCache.get(att.stored);
}
function isImageAttachment(att) {
  return IMAGE_EXT_RE.test(att.name || "") || IMAGE_EXT_RE.test(att.stored || "");
}
// stored -> Promise<object URL>; cached so transcript re-renders do
// not refetch the same file on every poll.
const attUrlCache = new Map();
function attachmentUrl(att) {
  if (!attUrlCache.has(att.stored)) {
    attUrlCache.set(att.stored, (async () => {
      const res = await api("/api/file?stored=" + encodeURIComponent(att.stored));
      if (!res.ok) throw new Error("relay HTTP " + res.status);
      const blob = await res.blob();
      if (blob.type && blob.type.indexOf("image/") !== 0) throw new Error("not an image: " + blob.type);
      return URL.createObjectURL(blob);
    })());
  }
  return attUrlCache.get(att.stored);
}
function makeAttChip(att) {
  const chip = document.createElement("button");
  chip.className = "att-chip";
  chip.textContent = "↓ " + att.name + (att.size !== undefined ? " · " + humanSize(att.size) : "");
  chip.title = "Download " + att.name;
  chip.addEventListener("click", () => downloadAttachment(att));
  return chip;
}
function attachmentChips(m) {
  if (!m.attachments || !m.attachments.length) return null;
  const zone = document.createElement("div");
  zone.className = "att-zone";
  for (const att of m.attachments) {
    if (isAudioAttachment(att)) {
      const aw = document.createElement("div");
      aw.className = "att-audio";
      const au = document.createElement("audio");
      au.className = "att-audio-el";
      au.controls = true;
      au.preload = "metadata";
      mediaUrl(att).then((u) => { au.src = u; }).catch(() => {
        if (aw.parentNode) aw.parentNode.replaceChild(makeAttChip(att), aw);
      });
      const cap = document.createElement("div");
      cap.className = "att-audio-cap";
      cap.textContent = "Voice message" + (att.size !== undefined ? " · " + humanSize(att.size) : "");
      aw.append(au, cap);
      zone.appendChild(aw);
      continue;
    }
    if (!isImageAttachment(att)) { zone.appendChild(makeAttChip(att)); continue; }
    const wrap = document.createElement("div");
    wrap.className = "att-img";
    const ph = document.createElement("div");
    ph.className = "att-img-ph";
    ph.textContent = "loading " + att.name + " …";
    wrap.appendChild(ph);
    zone.appendChild(wrap);
    attachmentUrl(att).then((url) => {
      const img = document.createElement("img");
      img.className = "att-img-el";
      img.alt = att.name;
      img.src = url;
      img.title = att.name + " — open full size";
      img.addEventListener("click", () => window.open(url, "_blank"));
      const cap = document.createElement("button");
      cap.className = "att-cap";
      cap.textContent = "↓ " + att.name + (att.size !== undefined ? " · " + humanSize(att.size) : "");
      cap.title = "Download " + att.name;
      cap.addEventListener("click", () => downloadAttachment(att));
      wrap.textContent = "";
      wrap.append(img, cap);
    }).catch(() => {
      // Fetch failed or the payload is not really an image: fall back
      // to the plain download chip.
      if (wrap.parentNode) wrap.parentNode.replaceChild(makeAttChip(att), wrap);
    });
  }
  return zone;
}

// Staged (uploaded, not yet sent) attachments per room.
const staged = {}; // room -> [{name, stored, size}]
function renderStaged(room) {
  const section = sectionFor(room);
  if (!section) return;
  const zone = section.querySelector(".staged-zone");
  if (!zone) return;
  zone.textContent = "";
  for (const att of staged[room] || []) {
    const chip = document.createElement("span");
    chip.className = "staged-chip";
    const label = document.createElement("span");
    label.textContent = att.name + " · " + humanSize(att.size);
    const x = document.createElement("button");
    x.textContent = "✕";
    x.title = "Remove attachment";
    x.addEventListener("click", () => {
      staged[room] = (staged[room] || []).filter((s) => s.stored !== att.stored);
      renderStaged(room);
    });
    chip.append(label, x);
    zone.appendChild(chip);
  }
}
async function uploadFile(room, file) {
  const res = await fetch(relayBase() + "/api/upload?room=" + encodeURIComponent(room), {
    method: "POST",
    headers: {
      "X-Relay-Token": settings.token,
      "X-File-Name": encodeURIComponent(file.name),
    },
    body: file,
  });
  if (!res.ok) throw new Error("upload HTTP " + res.status);
  const data = await res.json();
  (staged[room] = staged[room] || []).push({ name: data.name, stored: data.stored, size: data.size });
  renderStaged(room);
}

// ---------- chat: fetch + render ----------
function sectionFor(room) {
  return document.querySelector('.view[data-room="' + room + '"]');
}

async function fetchTranscript(room) {
  const data = await apiJson("/api/transcript?room=" + encodeURIComponent(room));
  return Array.isArray(data.messages) ? data.messages : [];
}

function renderMessages(section, messages) {
  const box = section.querySelector(".messages");
  const room = section.dataset.room;
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
  const st = stateFor(room);
  // Typewriter applies only to the newest agent message arriving AFTER
  // this room's first (history) render in this page session — and never
  // to a streaming message or one that was seen streaming.
  let freshId = null;
  if (st.primed && !reducedMotion) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.author !== "resi" && m.author !== "system") {
        if (!st.renderedIds.has(m.id) && !m.streaming && !st.streamedIds.has(m.id)) freshId = m.id;
        break;
      }
    }
  }
  box.textContent = "";
  if (messages.length === 0) {
    box.appendChild(emptyHero(section, room));
    st.primed = true;
    return;
  }
  // The room's latest agent message carries the regenerate affordance.
  let lastAgentId = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.author !== "resi" && m.author !== "system") { lastAgentId = m.id; break; }
  }
  let prevAuthor = null;
  for (const m of messages) {
    if (m.author === "system") {
      // Approval notes render as decidable cards once their record is
      // loaded; before that (or if the record is gone) the plain note
      // text below is the fallback.
      const apprRec = m.approval_id ? approvalsById[m.approval_id] : null;
      if (apprRec) {
        box.appendChild(approvalCardEl(m, apprRec));
        prevAuthor = null;
        continue;
      }
      const line = document.createElement("div");
      // Relay outcome notes carry a machine kind (approval / timeout /
      // error / queued / stopped) so failure modes read differently
      // from neutral notices instead of one grey blur.
      const kind = ["approval", "timeout", "error", "queued", "stopped"].includes(m.kind) ? m.kind : "";
      line.className = "msg-system" + (kind ? " sys-" + kind : "");
      if (m.cause) line.dataset.cause = m.cause;
      line.textContent = m.text;
      box.appendChild(line);
      prevAuthor = null;
      continue;
    }
    // Entry animation ONLY for genuinely new messages (not in
    // renderedIds yet, and not the first history render) — poll
    // re-renders of known messages never re-animate.
    const isNewMsg = st.primed && !st.renderedIds.has(m.id);
    st.renderedIds.add(m.id);
    if (m.streaming) st.streamedIds.add(m.id);
    else delete st.streamSince[m.id];
    const grouped = prevAuthor === m.author;
    const wrap = document.createElement("div");
    wrap.className = "msg" + (m.author === "resi" ? " own" : "") + (grouped ? " grouped" : "") + (m.superseded ? " superseded" : "") + (isNewMsg ? " msg-enter" : "");
    wrap.dataset.mid = m.id;
    const a = m.author === "resi" ? ownerAvatarObj() : agentById(m.author);
    wrap.appendChild(avatarEl(a && a.id ? a : { name: authorName(m.author), color: authorColor(m.author), avatar: (a && a.avatar) || "" }, "sm"));
    const body = document.createElement("div");
    body.className = "msg-body";
    if (!grouped) {
      const meta = document.createElement("div");
      meta.className = "msg-meta";
      const name = document.createElement("span");
      name.className = "msg-name";
      name.textContent = authorName(m.author);
      name.style.color = authorColor(m.author);
      const time = formatTime(m.ts);
      meta.appendChild(name);
      if (time) {
        const ts = document.createElement("span");
        ts.className = "msg-time";
        ts.textContent = " · " + time;
        meta.appendChild(ts);
      }
      body.appendChild(meta);
    }
    if (m.reply_to) body.appendChild(quoteBlock(section, messages, m));
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (m.author === "resi") {
      bubble.textContent = m.text; // user messages stay plain text
    } else if (m.streaming) {
      setBubbleStreaming(bubble, m);
    } else if (freshId === m.id) {
      startTypewriter(bubble, m);
    } else {
      setBubbleFinal(bubble, m);
    }
    body.appendChild(bubble);
    if (m.streaming) body.appendChild(streamMeta(section, m, st));
    const tags = [];
    if (m.edited) tags.push("edited");
    if (m.superseded) tags.push("superseded");
    if (m.interrupted) tags.push("interrupted");
    if (tags.length) {
      const tr = document.createElement("div");
      tr.className = "msg-tags";
      for (const t of tags) {
        const s = document.createElement("span");
        s.className = "msg-tag tag-" + t;
        s.textContent = t;
        tr.appendChild(s);
      }
      body.appendChild(tr);
    }
    if (m.author !== "resi" && m.tools && m.tools.length) body.appendChild(buildToolsBlock(m));
    const reacts = reactionsRow(section, m);
    if (reacts) body.appendChild(reacts);
    const chips = attachmentChips(m);
    if (chips) body.appendChild(chips);
    if (m.id === lastAgentId && !m.streaming) {
      const rr = document.createElement("div");
      rr.className = "regen-row";
      const rb = document.createElement("button");
      rb.className = "regen-btn";
      rb.textContent = "↻ regenerate";
      rb.title = "Regenerate this reply";
      rb.addEventListener("click", () => regenerate(room));
      rr.appendChild(rb);
      body.appendChild(rr);
    }
    wrap.appendChild(body);
    // The hover bar lives INSIDE .msg-body so it anchors to the
    // message's own content block, not the full-width row.
    body.appendChild(actionsBar(room, m, bubble));
    attachSwipeReply(wrap, bubble, room, m);
    box.appendChild(wrap);
    prevAuthor = m.author;
  }
  st.primed = true;
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ---------- streaming bubble + tool steps + message actions ----------
// The relay (waves 1-2) streams agent replies in place: a transcript
// message with streaming:true grows its text under the SAME id. It
// renders through the markdown renderer plus a blinking block cursor —
// never through the typewriter (ids seen streaming are remembered in
// st.streamedIds so the finalized message does not typewriter either).
function setBubbleStreaming(bubble, m) {
  bubble.classList.add("md");
  bubble.classList.add("streaming");
  bubble.innerHTML = renderMarkdown(m.text || "");
  const cur = document.createElement("span");
  cur.className = "stream-cursor";
  cur.textContent = "▌";
  const lastEl = bubble.querySelector("p:last-of-type, li:last-of-type, h1:last-of-type, h2:last-of-type, h3:last-of-type, h4:last-of-type");
  if (lastEl) lastEl.appendChild(cur); else bubble.appendChild(cur);
}

// Small status row under a streaming bubble: elapsed timer + Stop.
function streamMeta(section, m, st) {
  if (!st.streamSince[m.id]) st.streamSince[m.id] = Date.now();
  const row = document.createElement("div");
  row.className = "stream-meta";
  const lab = document.createElement("span");
  lab.className = "stream-elapsed";
  lab.dataset.since = String(st.streamSince[m.id]);
  lab.textContent = "streaming · " + fmtElapsed(Date.now() - st.streamSince[m.id]);
  const stop = document.createElement("button");
  stop.className = "stop-btn";
  stop.textContent = "■ stop";
  const a = agentById(m.author);
  stop.title = "Stop " + (a ? a.name : m.author);
  stop.addEventListener("click", () => stopAgent(section.dataset.room, m.author));
  row.append(lab, stop);
  return row;
}

// Short duration for status rows: 850ms under a second, else 1.2s.
function fmtDur(ms) {
  if (ms == null || isNaN(ms)) return "";
  if (ms < 1000) return Math.round(ms) + "ms";
  return (ms / 1000).toFixed(1).replace(/\.0$/, "") + "s";
}

// Collapsible tool-step list under an agent message — rendered as
// Antigravity-style STATUS ROWS: one quiet summary line (step count
// + total duration) expands to a row per tool (status glyph, name,
// input, duration); clicking a row toggles its output <pre>.
// Collapsed by default for finished messages; a streaming message
// shows its steps as they complete.
function buildToolsBlock(m) {
  const block = document.createElement("div");
  block.className = "tools-block";
  const head = document.createElement("button");
  head.className = "tools-head";
  const totalMs = m.tools.reduce((s, t) => s + (typeof t.duration_ms === "number" ? t.duration_ms : 0), 0);
  head.textContent = "⚙ " + m.tools.length + " tool step" + (m.tools.length === 1 ? "" : "s") +
    (totalMs > 0 ? " · " + fmtDur(totalMs) : "");
  const list = document.createElement("div");
  list.className = "tools-list";
  list.hidden = !m.streaming;
  head.addEventListener("click", () => { list.hidden = !list.hidden; });
  for (const t of m.tools) {
    const step = document.createElement("div");
    step.className = "tool-step" + (t.is_error ? " err" : "");
    const row = document.createElement("div");
    row.className = "tool-row";
    const status = document.createElement("span");
    status.className = "tool-status";
    status.textContent = t.is_error ? "✗" : "✓";
    const nm = document.createElement("span");
    nm.className = "tool-name";
    nm.textContent = t.name || "tool";
    const rawInput = typeof t.input === "string" ? t.input : JSON.stringify(t.input == null ? "" : t.input);
    const inp = document.createElement("span");
    inp.className = "tool-input";
    inp.textContent = rawInput.length > 60 ? rawInput.slice(0, 60) + "…" : rawInput;
    inp.title = rawInput;
    const dur = document.createElement("span");
    dur.className = "tool-dur";
    dur.textContent = t.duration_ms != null ? fmtDur(t.duration_ms) : "";
    row.append(status, nm, inp, dur);
    step.appendChild(row);
    if (t.output != null && t.output !== "") {
      const pre = document.createElement("pre");
      pre.className = "tool-output";
      pre.textContent = typeof t.output === "string" ? t.output : JSON.stringify(t.output, null, 2);
      pre.hidden = true;
      row.addEventListener("click", () => { pre.hidden = !pre.hidden; });
      step.appendChild(pre);
    }
    list.appendChild(step);
  }
  block.append(head, list);
  return block;
}

// Quote block rendered above a reply's bubble; clicking it scrolls to
// and flashes the original message.
function quoteBlock(section, messages, m) {
  const q = document.createElement("div");
  q.className = "msg-quote";
  const target = messages.find((x) => x.id === m.reply_to);
  if (!target) { q.textContent = "original message deleted"; return q; }
  const nm = document.createElement("span");
  nm.className = "q-name";
  nm.textContent = authorName(target.author);
  nm.style.color = authorColor(target.author);
  const sn = document.createElement("span");
  sn.className = "q-snippet";
  sn.textContent = (target.text || "").slice(0, 90);
  q.append(nm, sn);
  q.title = "Jump to original";
  q.addEventListener("click", () => {
    const box = section.querySelector(".messages");
    const el = [...box.querySelectorAll(".msg")].find((w) => w.dataset.mid === String(target.id));
    if (!el) return;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1300);
  });
  return q;
}

// Reaction pills under a message; clicking toggles my reaction.
function reactionsRow(section, m) {
  if (!m.reactions) return null;
  const emojis = Object.keys(m.reactions).filter((e) => Array.isArray(m.reactions[e]) && m.reactions[e].length);
  if (!emojis.length) return null;
  const row = document.createElement("div");
  row.className = "reactions";
  for (const em of emojis) {
    const pill = document.createElement("button");
    pill.className = "reaction-pill";
    pill.dataset.emoji = em;
    pill.textContent = em + " " + m.reactions[em].length;
    pill.addEventListener("click", () => reactTo(section.dataset.room, m.id, em));
    row.appendChild(pill);
  }
  return row;
}

// Hover quick-action bar (top-right of the message): Reply, React
// (opens the shared context menu at the button), Copy — the copy
// button keeps the legacy .msg-copy class and behaviour.
function actionsBar(room, m, bubble) {
  const bar = document.createElement("div");
  bar.className = "msg-actions";
  const mk = (label, cls, title, fn) => {
    const b = document.createElement("button");
    b.className = cls;
    b.textContent = label;
    b.title = title;
    b.addEventListener("click", (e) => { e.stopPropagation(); fn(e, b); });
    bar.appendChild(b);
    return b;
  };
  mk("reply", "act-btn act-reply", "Reply", () => setQuote(room, m));
  mk("react", "act-btn act-react", "React", (e) => {
    const r = e.target.getBoundingClientRect ? e.target.getBoundingClientRect() : { left: 0, bottom: 0 };
    openCtxMenu(room, m, r.left || 0, r.bottom || 0);
  });
  mk("copy", "act-btn msg-copy", "Copy message", (e, b) => {
    if (bubble && bubble._twFinish) bubble._twFinish();
    copyText(m.text || "");
    b.textContent = "copied";
    setTimeout(() => { b.textContent = "copy"; }, 1200);
  });
  // Per-message delete lives with the other quick actions (owner's
  // call): a red trash-can at the end of the bar. It deletes THIS
  // bubble, with a collapse animation.
  const del = document.createElement("button");
  del.className = "act-btn act-delchat";
  del.title = "Delete message";
  del.innerHTML = "<svg viewBox=\"0 0 24 24\" width=\"13\" height=\"13\" fill=\"none\" stroke=\"#e5534b\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 6h18\"/><path d=\"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6\"/><path d=\"M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2\"/><line x1=\"10\" y1=\"11\" x2=\"10\" y2=\"17\"/><line x1=\"14\" y1=\"11\" x2=\"14\" y2=\"17\"/></svg>";
  del.addEventListener("click", (e) => { e.stopPropagation(); deleteMessage(room, m.id); });
  bar.appendChild(del);
  return bar;
}

// Swipe-to-reply (touch/pen): drag a bubble to the right; past the
// threshold it quotes the message into the composer, WhatsApp-style.
// Mouse is excluded so desktop text selection keeps working.
function attachSwipeReply(wrap, bubble, room, m) {
  if (m.streaming || m.author === "system") return;
  const TH = 64;
  let sx = null, sy = null, dx = 0, active = false, hint = null;
  const ensureHint = () => {
    if (hint) return hint;
    hint = document.createElement("div");
    hint.className = "swipe-hint";
    hint.textContent = "\u21A9";
    wrap.appendChild(hint);
    return hint;
  };
  bubble.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    if (e.target.closest && e.target.closest("button, a, details, .msg-actions")) return;
    sx = e.clientX; sy = e.clientY; dx = 0; active = false;
  });
  bubble.addEventListener("pointermove", (e) => {
    if (sx === null) return;
    const ndx = e.clientX - sx, ndy = e.clientY - sy;
    if (!active) {
      if (ndx < 8 || Math.abs(ndx) <= Math.abs(ndy)) return;
      active = true;
      const wr = wrap.getBoundingClientRect();
      const br = bubble.getBoundingClientRect();
      const h = ensureHint();
      h.style.left = Math.max(0, br.left - wr.left - 34) + "px";
      h.style.top = (br.top - wr.top + 2) + "px";
    }
    dx = Math.max(0, Math.min(ndx, 96));
    bubble.style.transform = "translateX(" + dx + "px)";
    if (hint) hint.style.opacity = String(Math.min(1, dx / TH));
  });
  const end = () => {
    if (sx === null) return;
    const fire = active && dx >= TH;
    if (active) {
      bubble.classList.add("swipe-back");
      bubble.style.transform = "";
      if (hint) hint.style.opacity = "0";
      setTimeout(() => bubble.classList.remove("swipe-back"), 240);
    }
    sx = null; dx = 0; active = false;
    if (fire) setQuote(room, m);
  };
  bubble.addEventListener("pointerup", end);
  bubble.addEventListener("pointercancel", end);
}

// ---------- quote (reply) + edit composer state ----------
const quoteState = {}; // room -> {id, authorName, snippet}
const editState = {}; // room -> {id}
function setQuote(room, m) {
  quoteState[room] = { id: m.id, authorName: authorName(m.author), snippet: (m.text || "").slice(0, 80) };
  renderQuoteBar(room);
  const section = sectionFor(room);
  if (section) {
    const input = section.querySelector(".composer input");
    if (input) input.focus();
  }
}
function renderQuoteBar(room) {
  const section = sectionFor(room);
  if (!section) return;
  const bar = section.querySelector(".quote-bar");
  if (!bar) return;
  const q = quoteState[room];
  if (!q) { bar.hidden = true; bar.textContent = ""; return; }
  bar.hidden = false;
  bar.textContent = "";
  const span = document.createElement("span");
  span.className = "quote-bar-text";
  span.textContent = "Replying to " + q.authorName + ": " + q.snippet;
  const x = document.createElement("button");
  x.className = "bar-x";
  x.textContent = "×";
  x.title = "Cancel reply";
  x.addEventListener("click", () => { delete quoteState[room]; renderQuoteBar(room); });
  bar.append(span, x);
}
function startEdit(room, m) {
  editState[room] = { id: m.id };
  const section = sectionFor(room);
  if (section) {
    const input = section.querySelector(".composer input");
    if (input) { input.value = m.text || ""; input.focus(); }
    const btn = section.querySelector(".composer > button");
    if (btn) btn.textContent = "Save";
  }
  renderEditBar(room);
}
function cancelEdit(room) {
  delete editState[room];
  const section = sectionFor(room);
  if (section) {
    const input = section.querySelector(".composer input");
    if (input) input.value = "";
    const btn = section.querySelector(".composer > button");
    if (btn) btn.textContent = "Send";
  }
  renderEditBar(room);
}
function renderEditBar(room) {
  const section = sectionFor(room);
  if (!section) return;
  const bar = section.querySelector(".edit-bar");
  if (!bar) return;
  if (!editState[room]) { bar.hidden = true; bar.textContent = ""; return; }
  bar.hidden = false;
  bar.textContent = "";
  const span = document.createElement("span");
  span.className = "edit-bar-text";
  span.textContent = "Editing message";
  const x = document.createElement("button");
  x.className = "bar-x";
  x.textContent = "×";
  x.title = "Cancel edit";
  x.addEventListener("click", () => cancelEdit(room));
  bar.append(span, x);
}

// ---------- message actions against the relay ----------
async function reactTo(room, id, emoji) {
  try {
    const res = await api("/api/react", { method: "POST", body: JSON.stringify({ room: room, id: id, emoji: emoji }) });
    if (!res.ok) throw new Error("relay HTTP " + res.status);
    refreshRoom(room);
  } catch (e) {
    toast("Reaction failed: " + e.message, true);
  }
}
async function deleteMessage(room, id) {
  // Per-bubble delete with a collapse animation: the row shrinks and
  // fades out, then the state catches up. On failure the row is
  // restored and the error is toasted.
  const section = sectionFor(room);
  const row = section ? [...section.querySelectorAll(".msg")].find((w) => w.dataset.mid === String(id)) : null;
  if (row && !row.classList.contains("deleting")) {
    row.classList.add("deleting");
    row.style.height = row.offsetHeight + "px";
    requestAnimationFrame(() => requestAnimationFrame(() => {
      row.style.height = "0px";
      row.style.marginTop = "0px";
      row.style.marginBottom = "0px";
      row.style.paddingTop = "0px";
      row.style.paddingBottom = "0px";
    }));
    await new Promise((r) => setTimeout(r, 320));
  }
  try {
    const res = await api("/api/delete-message", { method: "POST", body: JSON.stringify({ room: room, id: id }) });
    if (!res.ok) throw new Error("relay HTTP " + res.status);
    const st = stateFor(room);
    st.messages = st.messages.filter((m) => m.id !== id);
    if (section) renderMessages(section, st.messages);
    toast("Message deleted");
  } catch (e) {
    if (row) {
      row.classList.remove("deleting");
      row.style.height = ""; row.style.marginTop = ""; row.style.marginBottom = "";
      row.style.paddingTop = ""; row.style.paddingBottom = "";
    }
    toast("Delete failed: " + e.message, true);
  }
}
async function regenerate(room) {
  const st = stateFor(room);
  try {
    const res = await api("/api/regenerate", { method: "POST", body: JSON.stringify({ room: room }) });
    if (!res.ok) throw new Error("relay HTTP " + res.status);
    const lastId = st.messages.length ? st.messages[st.messages.length - 1].id : null;
    if (room === "general" || room.indexOf("room:") === 0) {
      let lastUser = null;
      for (let i = st.messages.length - 1; i >= 0; i--) {
        if (st.messages[i].author === "resi") { lastUser = st.messages[i]; break; }
      }
      if (lastUser) {
        let tg = parseTags(lastUser.text || "");
        if (room.indexOf("room:") === 0) { const r = roomBySlug(room.slice(5)); const mem = tg.filter((a) => r && (r.members || []).includes(a.id)); tg = mem.length ? mem : memberAgents(r || { members: [] }); }
        for (const a of tg) addPending(room, a.id, lastId);
      }
    } else {
      addPending(room, room.slice(3), lastId);
    }
    renderThinking(room);
    refreshRoom(room);
  } catch (e) {
    toast("Regenerate failed: " + e.message, true);
  }
}

// ---------- shared message context menu ----------
// ONE menu element for the whole app; right-clicking any message (or
// the hover React button) fills and positions it. Items depend on the
// author: own messages get Edit/Delete, agent messages do not.
const REACTION_EMOJIS = ["👍", "❤️", "🔥", "😂", "👀"];
let ctxMenu = null;
function ensureCtxMenu() {
  if (ctxMenu) return ctxMenu;
  const el = document.createElement("div");
  el.className = "ctx-menu";
  el.hidden = true;
  document.body.appendChild(el);
  ctxMenu = el;
  return el;
}
function closeCtxMenu() { if (ctxMenu) ctxMenu.hidden = true; }
// Clamp a popup's top-left corner so the whole popup stays inside
// the viewport with `margin` px to spare on every side. Pure
// function (no DOM) — unit-tested in web-test/test-j.js.
function clampMenuPos(x, y, w, h, vw, vh, margin) {
  const m = margin == null ? 8 : margin;
  const nx = Math.max(m, Math.min(x, Math.max(m, vw - w - m)));
  const ny = Math.max(m, Math.min(y, Math.max(m, vh - h - m)));
  return { x: nx, y: ny };
}
function openCtxMenu(room, m, x, y) {
  const el = ensureCtxMenu();
  el.textContent = "";
  const addItem = (label, cls, fn) => {
    const b = document.createElement("button");
    b.className = "ctx-item" + (cls ? " " + cls : "");
    b.textContent = label;
    b.addEventListener("click", () => { closeCtxMenu(); fn(); });
    el.appendChild(b);
    return b;
  };
  addItem("Reply", "", () => setQuote(room, m));
  addItem("Copy", "", () => copyText(m.text || ""));
  const row = document.createElement("div");
  row.className = "ctx-react";
  for (const em of REACTION_EMOJIS) {
    const b = document.createElement("button");
    b.className = "ctx-emoji";
    b.textContent = em;
    b.title = "React " + em;
    b.addEventListener("click", () => { closeCtxMenu(); reactTo(room, m.id, em); });
    row.appendChild(b);
  }
  el.appendChild(row);
  if (m.author === "resi") {
    addItem("Edit", "", () => startEdit(room, m));
  } else if (!m.streaming) {
    // Regenerate only on the room's latest agent message.
    const msgs = stateFor(room).messages;
    let lastAgent = null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].author !== "resi" && msgs[i].author !== "system") { lastAgent = msgs[i]; break; }
    }
    if (lastAgent && lastAgent.id === m.id) addItem("Regenerate", "", () => regenerate(room));
  }
  addItem("Delete", "danger", () => deleteMessage(room, m.id));
  // Position, then measure and clamp into the viewport (8px
  // margin): right-clicking near the right/bottom edge used to push
  // the menu — reaction picker included — off the window edge.
  el.style.left = (x || 0) + "px";
  el.style.top = (y || 0) + "px";
  el.hidden = false;
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth || r.right || 0;
  const vh = window.innerHeight || r.bottom || 0;
  const pos = clampMenuPos(x || 0, y || 0, r.width || 0, r.height || 0, vw, vh, 8);
  el.style.left = pos.x + "px";
  el.style.top = pos.y + "px";
}
document.addEventListener("click", (e) => {
  if (ctxMenu && !ctxMenu.hidden && !ctxMenu.contains(e.target)) closeCtxMenu();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeCtxMenu(); });
document.addEventListener("scroll", () => closeCtxMenu(), true);

// ---------- (room-level delete removed) ----------
// The owner's "delete chat" meant deleting the selected bubble, not
// the whole room -- per-message delete lives in the hover bar and the
// context menu (deleteMessage). The relay's /api/chats/delete
// endpoint remains available but has no UI entry point.

function decorateChatHeads() { /* superseded: delete chat lives in the message actions bar + menus */ }

// ---------- thinking indicator ----------
// After a send, each agent expected to reply gets a pending entry. It
// renders as a terminal-style "name@relay: thinking ▌ · mm:ss" line
// (elapsed timer ticks every second) and clears when a message from
// that agent lands in the transcript — or when the relay posts an
// outcome note (timeout / stopped). After 660 s (the 600 s dispatch
// timeout + grace) it degrades to a muted "no response yet" note,
// which clears on the next transcript change in that room.
const pending = {}; // room -> Map(agentId -> {sinceId, startedAt, noted})
function addPending(room, agentId, sinceId) {
  if (!pending[room]) pending[room] = new Map();
  pending[room].set(agentId, { sinceId: sinceId, startedAt: Date.now(), noted: false });
}
function renderThinking(room) {
  const section = sectionFor(room);
  if (!section) return;
  const zone = section.querySelector(".thinking-zone");
  if (!zone) return;
  zone.textContent = "";
  const map = pending[room];
  if (!map) return;
  // While an agent's reply is streaming in this room, the streaming
  // bubble IS the progress indicator — hide that agent's thinking row
  // (its elapsed timer + Stop live on the bubble instead).
  const st = stateFor(room);
  const streamingAuthors = new Set(st.messages.filter((m) => m.streaming).map((m) => m.author));
  for (const [agentId, p] of map) {
    if (p.noted) {
      const note = document.createElement("div");
      note.className = "no-response";
      note.textContent = agentId + "@relay: no response yet";
      zone.appendChild(note);
    } else {
      if (streamingAuthors.has(agentId)) continue;
      // Chat-style typing bubble: avatar + a bubble with three
      // bouncing dots; the elapsed timer and Stop sit next to it.
      const row = document.createElement("div");
      row.className = "thinking";
      row.dataset.agent = agentId;
      const a = agentById(agentId);
      row.appendChild(avatarEl(a || { name: agentId, color: "#8a93a5" }, "sm"));
      const bub = document.createElement("div");
      bub.className = "think-bubble";
      const sr = document.createElement("span");
      sr.className = "sr-only";
      sr.textContent = agentId + "@relay: thinking";
      bub.appendChild(sr);
      const dots = document.createElement("span");
      dots.className = "tdots";
      for (let i = 0; i < 3; i++) {
        const d = document.createElement("span");
        d.className = "tdot";
        dots.appendChild(d);
      }
      bub.appendChild(dots);
      row.appendChild(bub);
      const el = document.createElement("span");
      el.className = "telapsed";
      el.textContent = " · 00:00";
      row.appendChild(el);
      const stop = document.createElement("button");
      stop.className = "stop-btn";
      stop.textContent = "■ stop";
      stop.title = "Stop " + (a ? a.name : agentId);
      stop.addEventListener("click", () => stopAgent(room, agentId));
      row.appendChild(stop);
      zone.appendChild(row);
    }
  }
}
function checkPending(room, messages) {
  const map = pending[room];
  if (!map || !map.size) return;
  const st = stateFor(room);
  let changed = false;
  for (const [agentId, p] of Array.from(map)) {
    const idx = messages.findIndex((m) => m.id === p.sinceId);
    const after = idx >= 0 ? messages.slice(idx + 1) : messages;
    // A still-streaming reply does NOT clear the wait — only a
    // finalized (non-streaming) message from the agent does.
    if (after.some((m) => m.author === agentId && !m.streaming)) { map.delete(agentId); changed = true; continue; }
    // Relay outcome notes end the wait for that agent. A timeout/error
    // note names the agent ("(kei did not respond — timeout)"); a stop
    // note ("(stopped by user)") names nobody, so it only clears when
    // a single agent is pending in the room. Without this, the row
    // outlived a dispatch that had already ended (e.g. at the timeout)
    // until the 240 s degrade kicked in.
    const outcomeNote = after.some((m) => m.author === "system" && typeof m.text === "string" &&
      (m.text.startsWith("(" + agentId + " did not respond") ||
       (map.size === 1 && m.text.startsWith("(stopped"))));
    if (outcomeNote) { map.delete(agentId); changed = true; continue; }
    if (p.noted && st.sigChanged) { map.delete(agentId); changed = true; }
  }
  if (changed) renderThinking(room);
}

async function stopAgent(room, agentId) {
  const clearThinking = () => {
    const map = pending[room];
    if (map) { map.delete(agentId); renderThinking(room); }
  };
  try {
    const res = await api("/api/stop", {
      method: "POST",
      body: JSON.stringify({ room: room, agent: agentId }),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* non-JSON body */ }
    if (res.ok) {
      // {ok:true} = the dispatch was killed. {ok:false,
      // reason:"not_running"} = it had already ended on its own (e.g.
      // at the dispatch timeout) — a QUIET success: just clear the
      // thinking row, no toast either way it reads as an error.
      clearThinking();
      if (data && data.ok) toast("Stopped " + agentId);
      return;
    }
    if (res.status >= 500) throw new Error("relay HTTP " + res.status);
    // Other 4xx (unknown agent/route): nothing is running either way,
    // so clear the row quietly. Error toasts are reserved for network
    // failures and 5xx.
    clearThinking();
  } catch (e) {
    toast("Stop failed: " + e.message, true);
  }
}

// Typing dots animate in pure CSS (see .tdot in app.css).
function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return mm + ":" + ss;
}
setInterval(() => {
  const now = Date.now();
  for (const room of Object.keys(pending)) {
    let changed = false;
    const section = sectionFor(room);
    for (const [agentId, p] of pending[room]) {
      if (!p.noted && now - p.startedAt > 660000) { p.noted = true; changed = true; continue; }
      if (!p.noted && section) {
        const row = section.querySelector('.thinking[data-agent="' + agentId + '"]');
        const el = row ? row.querySelector(".telapsed") : null;
        if (el) el.textContent = " · " + fmtElapsed(now - p.startedAt);
      }
    }
    if (changed) renderThinking(room);
  }
  // Streaming-bubble timers tick on the same 1 s cadence.
  document.querySelectorAll(".stream-elapsed").forEach((el) => {
    const since = Number(el.dataset.since || 0);
    if (since) el.textContent = "streaming · " + fmtElapsed(now - since);
  });
}, 1000);

// ---------- refresh ----------
let relayUp = null;
function noteRelay(ok) {
  if (relayUp !== ok) {
    relayUp = ok;
    setRelayPill(!settings.token ? "warn" : ok ? "ok" : "off");
    updateDots(ok);
  }
}

// Change signature for a transcript. Streaming updates mutate a
// message IN PLACE (same id, same count, growing text), so the old
// length+last-id signature never fired for them. The signature now
// covers the last 3 messages' id, text length, streaming/edited/
// superseded flags, tool-step count, a cheap reactions hash and
// reply_to — any in-place change re-renders.
function transcriptSig(messages) {
  const tail = messages.slice(-3).map((m) => {
    const reacts = m.reactions
      ? Object.keys(m.reactions).map((k) => k + ":" + (m.reactions[k] || []).length).join(",")
      : "";
    return [
      m.id, (m.text || "").length,
      m.streaming ? "s" : "", m.edited ? "e" : "", m.superseded ? "x" : "",
      m.tools ? "t" + m.tools.length : "", reacts, m.reply_to || "",
    ].join(".");
  }).join("|");
  return messages.length + ":" + tail;
}

async function refreshRoom(room, isPreviewCycle) {
  const st = stateFor(room);
  try {
    const messages = await fetchTranscript(room);
    noteRelay(true);
    const section = sectionFor(room);
    if (section) section.querySelector(".relay-error").hidden = true;
    const last = messages[messages.length - 1];
    const sig = transcriptSig(messages);
    st.sigChanged = sig !== st.sig;
    if (st.sigChanged) {
      const prevUnread = st.unread;
      // unread bookkeeping
      if (st.seenId === undefined) {
        st.seenId = last ? last.id : null; // baseline: no badges on first load
      } else if (viewForRoom(room) !== activeView) {
        const idx = messages.findIndex((m) => m.id === st.seenId);
        const fresh = idx >= 0 ? messages.slice(idx + 1) : messages;
        st.unread = fresh.filter((m) => m.author !== "resi").length;
      } else {
        st.seenId = last ? last.id : null;
        st.unread = 0;
      }
      st.messages = messages;
      st.sig = sig;
      st.fetched = true;
      maybeNotify(room, prevUnread, messages);
      if (room.indexOf("dm:") === 0) refreshUsage(room.slice(3), false);
      if (section) renderMessages(section, messages);
      checkPending(room, messages);
      renderThinking(room);
      updateSidebarRow(room);
    }
  } catch (e) {
    noteRelay(false);
    const section = sectionFor(room);
    if (section && viewForRoom(room) === activeView) section.querySelector(".relay-error").hidden = false;
  }
}

// ---------- mentions + who-will-reply ----------
function parseTags(text) {
  if (/@all\b/i.test(text)) {
    // Mirrors the relay: @all reaches every dispatchable agent.
    return agents.filter((a) => a.type === "hermes" || a.type === "nats");
  }
  const found = [];
  const re = /@([A-Za-z0-9_-]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const key = m[1].toLowerCase();
    const a = agents.find((x) => x.id.toLowerCase() === key || x.name.toLowerCase() === key);
    if (a && !found.includes(a)) found.push(a);
  }
  return found;
}

function updateHint(section, room) {
  const hint = section.querySelector(".reply-hint");
  if (!hint) return;
  const input = section.querySelector(".composer input");
  const text = input.value;
  if (room === "general") {
    if (!text.trim()) { hint.textContent = "Tag an agent with @ to get a reply"; return; }
    const tags = parseTags(text);
    hint.textContent = tags.length
      ? tags.map((a) => a.name).join(" + ") + " will reply"
      : "No tags — everyone stays silent";
  } else if (room.indexOf("room:") === 0) {
    const r = roomBySlug(room.slice(5));
    if (!text.trim()) { hint.textContent = "Untagged messages go to all members"; return; }
    const tags = parseTags(text).filter((a) => r && (r.members || []).includes(a.id));
    hint.textContent = tags.length ? tags.map((a) => a.name).join(" + ") + " will reply" : "All members will reply";
  } else {
    const a = agentById(room.slice(3));
    hint.textContent = text.trim() && a ? a.name + " will reply" : "";
  }
}

// ---------- composer autocomplete: @mentions + /skills ----------
// One menu, two trigger modes:
//   "@" in #general -> agents, plus an "all — everyone" entry (@all)
//   "/" anywhere    -> skills: the DM agent's own skills, or in #general
//                      the union of all Hermes agents' skills (labelled
//                      with the owning agent). Skill lists come from
//                      /api/agents/<id>/skills and are session-cached.
function wireMentions(section, room) {
  const input = section.querySelector(".composer input");
  const menu = section.querySelector(".mention-menu");
  let items = []; // {insert, name, sub, color, agentId|null, glyph|null}
  let sel = 0;
  let scanKey = null; // trigger mode + partial text the items were built for

  function close() { menu.hidden = true; items = []; scanKey = null; }
  // Paint the .sel highlight in place (no DOM rebuild, so the menu's
  // scroll position survives) and keep the active row inside the
  // menu's visible window. The menu is height-capped (240px, ~5 rows),
  // so without this the selection walks off-screen past the cap and
  // ArrowDown looks stuck at the bottom edge.
  function paintSel() {
    const kids = menu.children;
    for (let i = 0; i < kids.length; i++) kids[i].classList.toggle("sel", i === sel);
    const el = kids[sel];
    if (!el) return;
    if (typeof el.scrollIntoView === "function") {
      try { el.scrollIntoView({ block: "nearest" }); } catch (e) { /* ignore */ }
    }
    const top = el.offsetTop || 0;
    const h = el.offsetHeight || 0;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (h && menu.clientHeight && top + h > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = top + h - menu.clientHeight;
    }
  }
  function render() {
    menu.textContent = "";
    items.forEach((it, i) => {
      const b = document.createElement("button");
      b.className = "mention-item" + (i === sel ? " sel" : "");
      if (it.agentId) {
        b.appendChild(avatarEl(agentById(it.agentId) || { name: it.name, color: it.color }, "sm"));
      } else {
        const g = document.createElement("span");
        g.className = "hash-avatar";
        g.textContent = it.glyph || "/";
        b.appendChild(g);
      }
      const main = document.createElement("span");
      const nm = document.createElement("span");
      nm.textContent = it.name;
      if (it.color) nm.style.color = it.color;
      const role = document.createElement("span");
      role.className = "m-role";
      role.textContent = it.sub || "";
      main.append(nm, role);
      b.appendChild(main);
      b.addEventListener("mouseenter", () => { if (sel !== i) { sel = i; paintSel(); } });
      b.addEventListener("mousedown", (e) => { e.preventDefault(); pick(it); });
      menu.appendChild(b);
    });
    menu.hidden = items.length === 0;
    if (!menu.hidden) paintSel();
  }
  function partialFor(re) {
    const pos = input.selectionStart || 0;
    const before = input.value.slice(0, pos);
    const m = before.match(re);
    return m ? { start: pos - m[2].length - 1, partial: m[2] } : null;
  }
  const SLASH_RE = /(^|\s)\/([A-Za-z0-9_.-]*)$/;
  const MENTION_RE = /(^|\s)@([A-Za-z0-9_-]*)$/;

  function skillItems(q) {
    const out = [];
    const targets = room === "general"
      ? agents.filter((a) => a.type === "hermes")
      : room.indexOf("dm:") === 0 ? [agentById(room.slice(3))].filter(Boolean) : [];
    for (const a of targets) {
      const d = skillsData[a.id];
      if (!d) { fetchSkills(a.id).then(() => scan()); continue; }
      for (const s of d.skills) {
        if (!s.name.toLowerCase().startsWith(q.toLowerCase())) continue;
        out.push({
          insert: "/" + s.name + " ",
          name: "/" + s.name,
          sub: (room === "general" ? a.name + " · " : "") + (s.description || ""),
          color: agentColor(a),
          glyph: "/",
        });
      }
    }
    return out;
  }
  // Adopt a freshly built item list. The selection resets to the top
  // ONLY when the filter text itself changed; re-scans triggered by
  // async skill fetches resolving (or any other repeat scan with the
  // same partial) must keep the user's keyboard position — resetting
  // it on every fetch made ArrowDown feel stuck near the top.
  function adoptItems(list, key) {
    items = list;
    if (key !== scanKey) { scanKey = key; sel = 0; }
    if (sel > items.length - 1) sel = Math.max(0, items.length - 1);
  }
  function scan() {
    const sp = partialFor(SLASH_RE);
    if (sp) { adoptItems(skillItems(sp.partial), "/:" + sp.partial); render(); return; }
    if (room !== "general" && room.indexOf("room:") !== 0) { close(); return; }
    const mp = partialFor(MENTION_RE);
    if (!mp) { close(); return; }
    const q = mp.partial.toLowerCase();
    const list = [];
    if ("all".startsWith(q)) {
      list.push({ insert: "@all ", name: "all", sub: "everyone — all agents reply", glyph: "@" });
    }
    for (const a of agents) {
      if (a.id.toLowerCase().startsWith(q) || a.name.toLowerCase().startsWith(q)) {
        list.push({
          insert: "@" + a.id + " ", name: a.name,
          sub: a.role || a.type || "", color: agentColor(a), agentId: a.id,
        });
      }
    }
    adoptItems(list, "@:" + mp.partial);
    render();
  }
  function pick(it) {
    const cur = it.insert.charAt(0) === "/" ? partialFor(SLASH_RE) : partialFor(MENTION_RE);
    if (!cur) return;
    const pos = input.selectionStart || 0;
    input.value = input.value.slice(0, cur.start) + it.insert + input.value.slice(pos);
    const caret = cur.start + it.insert.length;
    input.setSelectionRange(caret, caret);
    close();
    updateHint(section, room);
    input.focus();
  }
  input.addEventListener("input", scan);
  input.addEventListener("click", scan);
  input.addEventListener("blur", () => setTimeout(close, 120));
  input.addEventListener("keydown", (e) => {
    if (menu.hidden || !items.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(sel + 1, items.length - 1); paintSel(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(sel - 1, 0); paintSel(); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopImmediatePropagation(); pick(items[sel]); }
    else if (e.key === "Escape") { close(); }
  });
  return { isOpen: () => !menu.hidden && items.length > 0 };
}

// ---------- send ----------
async function sendMessage(room, section) {
  const st = stateFor(room);
  const input = section.querySelector(".composer input");
  const button = section.querySelector(".composer > button");
  const text = input.value.trim();
  // Edit mode: the composer submits to /api/edit instead of /api/send.
  const editing = editState[room];
  if (editing) {
    if (!text || button.disabled) return;
    button.disabled = true;
    input.disabled = true;
    try {
      const res = await api("/api/edit", {
        method: "POST",
        body: JSON.stringify({ room: room, id: editing.id, text: text }),
      });
      if (!res.ok) throw new Error("relay HTTP " + res.status);
      delete editState[room];
      input.value = "";
      button.textContent = "Send";
      renderEditBar(room);
      noteRelay(true);
      refreshRoom(room);
    } catch (e) {
      toast("Edit failed: " + e.message, true);
    } finally {
      button.disabled = false;
      input.disabled = false;
      input.focus();
    }
    return;
  }
  const atts = (staged[room] || []).slice();
  if ((!text && !atts.length) || button.disabled) return;
  button.disabled = true;
  input.disabled = true;
  try {
    const sendBody = { room: room, text: text, attachments: atts };
    if (quoteState[room]) sendBody.reply_to = quoteState[room].id;
    const res = await api("/api/send", {
      method: "POST",
      body: JSON.stringify(sendBody),
    });
    if (!res.ok) throw new Error("relay HTTP " + res.status);
    const lastId = st.messages.length ? st.messages[st.messages.length - 1].id : null;
    input.value = "";
    if (quoteState[room]) { delete quoteState[room]; renderQuoteBar(room); }
    staged[room] = [];
    renderStaged(room);
    updateHint(section, room);
    noteRelay(true);
    section.querySelector(".relay-error").hidden = true;
    // who is expected to reply?
    if (room === "general") {
      for (const a of parseTags(text)) addPending(room, a.id, lastId);
    } else if (room.indexOf("room:") === 0) {
      const r = roomBySlug(room.slice(5));
      const tags = parseTags(text).filter((a) => r && (r.members || []).includes(a.id));
      const targets = tags.length ? tags : memberAgents(r || { members: [] });
      for (const a of targets) addPending(room, a.id, lastId);
    } else {
      addPending(room, room.slice(3), lastId);
    }
    renderThinking(room);
    refreshRoom(room);
  } catch (e) {
    noteRelay(false);
    section.querySelector(".relay-error").hidden = false;
  } finally {
    button.disabled = false;
    input.disabled = false;
    input.focus();
  }
}

// ---------- sidebar hide/show (Antigravity-style) ----------
const zaShell = document.getElementById("shell");
function sidebarHidden() { return !!(zaShell && zaShell.classList.contains("sidebar-hidden")); }
function applySidebarHidden(hidden) {
  if (zaShell) zaShell.classList.toggle("sidebar-hidden", hidden);
  try { localStorage.setItem("za-sidebar-hidden", hidden ? "1" : "0"); } catch (e) {}
}
{
  const t = document.getElementById("btn-sidebar-toggle");
  if (t) t.addEventListener("click", () => applySidebarHidden(!sidebarHidden()));
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === "b" || e.key === "B")) {
      e.preventDefault();
      applySidebarHidden(!sidebarHidden());
    }
  });
  try { if (localStorage.getItem("za-sidebar-hidden") === "1") applySidebarHidden(true); } catch (e) {}
}

function wireComposer(section, room) {
  const input = section.querySelector(".composer input");
  const button = section.querySelector(".composer > button");
  const mentions = wireMentions(section, room);
  button.addEventListener("click", () => sendMessage(room, section));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !mentions.isOpen()) sendMessage(room, section);
  });
  input.addEventListener("input", () => updateHint(section, room));
  updateHint(section, room);

  // Code-block copy buttons (event delegation; blocks are re-rendered).
  const box = section.querySelector(".messages");
  box.addEventListener("click", (e) => {
    const b = e.target.closest ? e.target.closest(".copy-btn") : null;
    if (!b) return;
    const code = b.parentElement.querySelector("code");
    if (code) copyText(code.textContent);
    b.textContent = "Copied";
    setTimeout(() => { b.textContent = "Copy"; }, 1200);
  });

  // Right-click a message -> the shared context menu.
  box.addEventListener("contextmenu", (e) => {
    const wrap = e.target.closest ? e.target.closest(".msg") : null;
    if (!wrap || !wrap.dataset.mid) return;
    const m = stateFor(room).messages.find((x) => String(x.id) === wrap.dataset.mid);
    if (!m) return;
    e.preventDefault();
    openCtxMenu(room, m, e.clientX || 0, e.clientY || 0);
  });

  // Esc cancels edit mode.
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && editState[room]) cancelEdit(room);
  });

  // Attachments: attach button + drag-and-drop onto the view.
  const attachBtn = section.querySelector(".attach-btn");
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.multiple = true;
  fileInput.hidden = true;
  section.appendChild(fileInput);
  const doUploads = (files) => {
    for (const f of files) {
      uploadFile(room, f).catch((err) => toast("Upload failed: " + err.message, true));
    }
  };
  if (attachBtn) attachBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    doUploads(Array.from(fileInput.files || []));
    fileInput.value = "";
  });
  section.addEventListener("dragover", (e) => {
    e.preventDefault();
    section.classList.add("dragover");
  });
  section.addEventListener("dragleave", () => section.classList.remove("dragover"));
  section.addEventListener("drop", (e) => {
    e.preventDefault();
    section.classList.remove("dragover");
    if (e.dataTransfer && e.dataTransfer.files) doUploads(Array.from(e.dataTransfer.files));
  });

  // Voice notes: click the mic, record, Send voice (or Cancel).
  const micBtn = section.querySelector(".mic-btn");
  const composerEl = section.querySelector(".composer");
  const recBar = section.querySelector(".rec-bar");
  const recTime = section.querySelector(".rec-time");
  let rec = null;
  const fmtRec = (s) => Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  async function startVoice() {
    if (rec) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
      toast("Voice is not supported in this browser", true);
      return;
    }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { toast("Microphone blocked — allow mic access to send voice", true); return; }
    const mr = new MediaRecorder(stream);
    const chunks = [];
    mr.addEventListener("dataavailable", (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); });
    mr.addEventListener("stop", async () => {
      const discard = rec && rec.discard;
      if (rec && rec.timer) clearInterval(rec.timer);
      if (rec && rec.stream) rec.stream.getTracks().forEach((t) => t.stop());
      composerEl.classList.remove("recording");
      if (recBar) recBar.hidden = true;
      const mime = mr.mimeType || "audio/webm";
      rec = null;
      if (discard || !chunks.length) return;
      const blob = new Blob(chunks, { type: mime });
      const ext = mime.indexOf("ogg") >= 0 ? "ogg" : mime.indexOf("mp4") >= 0 ? "m4a" : "webm";
      const file = new File([blob], "voice-" + new Date().toISOString().replace(/[:.]/g, "-") + "." + ext, { type: mime });
      try { await uploadFile(room, file); await sendMessage(room, section); }
      catch (e) { toast("Voice send failed: " + e.message, true); }
    });
    rec = { mr: mr, stream: stream, chunks: chunks, discard: false, timer: null };
    mr.start(250);
    composerEl.classList.add("recording");
    if (recBar) recBar.hidden = false;
    const t0 = Date.now();
    if (recTime) recTime.textContent = "0:00";
    rec.timer = setInterval(() => { if (recTime) recTime.textContent = fmtRec(Math.floor((Date.now() - t0) / 1000)); }, 250);
  }
  if (micBtn) micBtn.addEventListener("click", startVoice);
  const recCancel = section.querySelector(".rec-cancel");
  const recSend = section.querySelector(".rec-send");
  if (recCancel) recCancel.addEventListener("click", () => { if (rec) { rec.discard = true; rec.mr.stop(); } });
  if (recSend) recSend.addEventListener("click", () => { if (rec) rec.mr.stop(); });
}

// ---------- Settings popup (Antigravity-style modal) ----------
let settingsWired = false;
function openSettings() {
  if (!settingsWired) { wireSettingsPopup(); settingsWired = true; }
  const m = document.getElementById("settings-modal");
  if (m) m.hidden = false;
}
function closeSettings() {
  const m = document.getElementById("settings-modal");
  if (m) m.hidden = true;
}
function wireSettingsPopup() {
  const m = document.getElementById("settings-modal");
  if (!m) return;
  m.addEventListener("click", (e) => { if (e.target === m) closeSettings(); });
  const x = document.getElementById("settings-close");
  if (x) x.addEventListener("click", closeSettings);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSettings(); });
  const navBtns = [...m.querySelectorAll(".set-nav-btn")];
  const panes = [...m.querySelectorAll(".set-pane")];
  const activate = (key) => {
    navBtns.forEach((b) => b.classList.toggle("active", b.dataset.spane === key));
    panes.forEach((p) => { p.hidden = p.dataset.pane !== key; });
  };
  navBtns.forEach((b) => b.addEventListener("click", () => activate(b.dataset.spane)));
  const search = document.getElementById("settings-search");
  if (search) search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    m.querySelectorAll(".set-pane .set-row").forEach((row) => {
      row.style.display = !q || row.textContent.toLowerCase().indexOf(q) >= 0 ? "" : "none";
    });
  });
}

// ---------- Settings: relay token + session ----------
const setAddressEl = document.getElementById("set-relay-address");
const setTokenEl = document.getElementById("set-relay-token");
setAddressEl.value = relayBase();
let addressSaveTimer = null;
setAddressEl.addEventListener("input", () => {
  clearTimeout(addressSaveTimer);
  addressSaveTimer = setTimeout(() => {
    settings.relayAddress = setAddressEl.value.trim() || DEFAULT_RELAY;
    saveSettings();
    toast("Relay address saved");
    refreshRoom(roomForView(activeView) || "general");
  }, 400);
});

let tokenSaveTimer = null;
setTokenEl.addEventListener("input", () => {
  clearTimeout(tokenSaveTimer);
  tokenSaveTimer = setTimeout(() => {
    settings.token = setTokenEl.value.trim();
    saveSettings();
    setRelayPill(!settings.token ? "warn" : relayUp ? "ok" : "off");
    refreshRoom(roomForView(activeView) || "general");
    toast("Relay token saved");
  }, 400);
});

const setPwEl = document.getElementById("set-access-password");
document.getElementById("btn-set-password").addEventListener("click", async () => {
  const pw = setPwEl.value;
  if (!pw || pw.length < 6) { toast("Password must be at least 6 characters", true); return; }
  try {
    const res = await api("/api/access-password", { method: "POST", body: JSON.stringify({ password: pw }) });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || ("relay HTTP " + res.status)); }
    setPwEl.value = "";
    toast("Access password set — on the login screen, type it in the token box");
  } catch (e) { toast("Could not set password: " + e.message, true); }
});

document.getElementById("btn-logout").addEventListener("click", () => {
  try { localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
  location.reload();
});

// ---------- Settings: your avatar ----------
// The picture lives on the relay (web/avatars/resi.<ext>), so it shows
// on every device — unlike the token, it is NOT browser-local state.
const ownerAvatarPreviewEl = document.getElementById("owner-avatar-preview");
const ownerAvatarFileEl = document.getElementById("owner-avatar-file");
const ownerAvatarRemoveBtn = document.getElementById("btn-owner-avatar-remove");

function renderOwnerAvatar() {
  if (!ownerAvatarPreviewEl) return;
  ownerAvatarPreviewEl.textContent = "";
  ownerAvatarPreviewEl.appendChild(avatarEl(ownerAvatarObj(), "lg"));
  if (ownerAvatarRemoveBtn) ownerAvatarRemoveBtn.hidden = !ownerAvatar;
}

// Downscale to a 256x256 centre-cropped square PNG before upload —
// small, and consistent with the agent avatars' stored copies.
function downscaleAvatarFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const size = 256;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale, h = img.height * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        URL.revokeObjectURL(url);
        if (canvas.toBlob) {
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("could not process image"))), "image/png");
        } else {
          reject(new Error("could not process image"));
        }
      } catch (e) { reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("could not read image")); };
    img.src = url;
  });
}

// Re-render every already-loaded transcript so the new picture shows
// next to past messages right away, not just on the next poll (the
// Settings view is usually on top when this runs, so don't limit it
// to the active room).
function refreshVisibleAvatars() {
  for (const room of Object.keys(roomState)) {
    const st = roomState[room];
    if (!st.fetched) continue;
    const section = sectionFor(room);
    if (section) renderMessages(section, st.messages);
  }
}

document.getElementById("btn-owner-avatar-upload").addEventListener("click", () => ownerAvatarFileEl.click());
ownerAvatarFileEl.addEventListener("change", async () => {
  const file = ownerAvatarFileEl.files && ownerAvatarFileEl.files[0];
  ownerAvatarFileEl.value = "";
  if (!file) return;
  let blob = file;
  try { blob = await downscaleAvatarFile(file); } catch (e) { /* fall back to the original file */ }
  try {
    const res = await api("/api/owner/avatar", {
      method: "POST",
      body: blob,
      headers: { "Content-Type": blob.type || "image/png" },
    });
    if (!res.ok) throw new Error("relay HTTP " + res.status);
    const data = await res.json();
    ownerAvatar = data.owner_avatar || "";
    renderOwnerAvatar();
    refreshVisibleAvatars();
    toast("Avatar updated");
  } catch (e) {
    toast("Avatar upload failed — image must be under 4 MB", true);
  }
});
ownerAvatarRemoveBtn.addEventListener("click", async () => {
  try {
    const data = await apiJson("/api/owner/avatar", { method: "DELETE" });
    ownerAvatar = data.owner_avatar || "";
    renderOwnerAvatar();
    refreshVisibleAvatars();
    toast("Avatar removed");
  } catch (e) {
    toast("Could not remove avatar", true);
  }
});

// ---------- Settings: agents CRUD ----------
const agentsListEl = document.getElementById("agents-list");
const agentsErrorEl = document.getElementById("agents-error");
let crudOpen = false;

const COLOR_SWATCHES = ["#b4a3e8", "#5aa2ff", "#b48cff", "#3ec6b8", "#e06c5f", "#7ac74f", "#e88bb0", "#8a93a5"];
function presetAvatar(c1, c2, glyph) {
  const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96'>" +
    "<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'>" +
    "<stop offset='0' stop-color='" + c1 + "'/><stop offset='1' stop-color='" + c2 + "'/>" +
    "</linearGradient></defs>" +
    "<rect width='96' height='96' fill='url(#g)'/>" +
    "<text x='48' y='62' font-size='40' text-anchor='middle' fill='rgba(255,255,255,.85)' font-family='monospace'>" + glyph + "</text></svg>";
  return "data:image/svg+xml," + encodeURIComponent(svg);
}
const PRESET_AVATARS = [
  presetAvatar("#b4a3e8", "#5b4a9e", "Z"),
  presetAvatar("#5aa2ff", "#274b8f", "~"),
  presetAvatar("#b48cff", "#5b3a9e", "M"),
  presetAvatar("#3ec6b8", "#14524c", "S"),
];

function slugify(name) {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "agent";
}

function transportLabel(a) {
  const t = a.type === "webpanel" ? "web panel" : a.type === "nats" ? "NATS" : "Hermes profile";
  return t + (a.target ? ": " + a.target : "");
}

function renderAgentsSettings() {
  agentsListEl.textContent = "";
  for (const a of agents) {
    const row = document.createElement("div");
    row.className = "agent-row";
    row.appendChild(avatarEl(a, "sm"));
    const main = document.createElement("div");
    main.className = "a-main";
    const nm = document.createElement("div");
    nm.className = "a-name";
    nm.textContent = a.name;
    nm.style.color = agentColor(a);
    const sub = document.createElement("div");
    sub.className = "a-sub";
    sub.textContent = transportLabel(a) + (a.role ? " · " + a.role : "");
    const sk = document.createElement("span");
    sk.className = "a-skills";
    sub.appendChild(sk);
    const paintSkills = () => {
      const d = skillsData[a.id];
      if (d) sk.textContent = " · " + d.skills.length + " skills";
    };
    paintSkills();
    if (!skillsData[a.id]) fetchSkills(a.id).then(paintSkills);
    main.append(nm, sub);
    const edit = document.createElement("button");
    edit.className = "btn";
    edit.textContent = "Edit";
    edit.addEventListener("click", () => openAgentForm(row, a));
    row.append(main, edit);
    agentsListEl.appendChild(row);
  }
}

// Shared add/edit form. existing=null → add mode.
function agentForm(existing) {
  crudOpen = true;
  const isEdit = !!existing;
  const data = existing ? Object.assign({}, existing) : {
    id: "", name: "", role: "", color: COLOR_SWATCHES[agents.length % COLOR_SWATCHES.length],
    type: "hermes", target: "", avatar: "", panel: false, panel_url: "",
  };
  const form = document.createElement("div");
  form.className = "agent-form";

  const grid = document.createElement("div");
  grid.className = "grid";
  function field(label, el, full) {
    const f = document.createElement("div");
    f.className = "field" + (full ? " full" : "");
    const l = document.createElement("label");
    l.textContent = label;
    f.append(l, el);
    grid.appendChild(f);
    return el;
  }
  function textInput(val, ph) {
    const i = document.createElement("input");
    i.type = "text";
    i.value = val || "";
    i.placeholder = ph || "";
    i.autocomplete = "off";
    i.spellcheck = false;
    return i;
  }
  const nameI = field("NAME", textInput(data.name, "Agent name"));
  const roleI = field("ROLE", textInput(data.role, "What this agent does"));
  const typeI = document.createElement("select");
  for (const t of ["hermes", "nats", "webpanel"]) {
    const o = document.createElement("option");
    o.value = t;
    o.textContent = t === "hermes" ? "Hermes profile" : t === "nats" ? "NATS subject" : "Web panel";
    if (data.type === t) o.selected = true;
    typeI.appendChild(o);
  }
  field("TYPE", typeI);
  const targetI = field("TARGET", textInput(data.target, "profile name / subject / —"));
  const avatarI = field("AVATAR IMAGE URL", textInput(data.avatar, "https://… (blank = initial)"), true);

  // color swatches + custom
  const colorWrap = document.createElement("div");
  colorWrap.className = "swatches";
  let chosenColor = data.color || COLOR_SWATCHES[0];
  const customColor = document.createElement("input");
  customColor.type = "color";
  customColor.value = chosenColor;
  for (const c of COLOR_SWATCHES) {
    const s = document.createElement("button");
    s.className = "swatch" + (c === chosenColor ? " sel" : "");
    s.style.background = c;
    s.title = c;
    s.addEventListener("click", () => {
      chosenColor = c;
      customColor.value = c;
      colorWrap.querySelectorAll(".swatch").forEach((x) => x.classList.toggle("sel", x === s));
    });
    colorWrap.appendChild(s);
  }
  customColor.addEventListener("input", () => {
    chosenColor = customColor.value;
    colorWrap.querySelectorAll(".swatch").forEach((x) => x.classList.remove("sel"));
  });
  colorWrap.appendChild(customColor);
  field("COLOR", colorWrap);

  // preset avatars
  const presetWrap = document.createElement("div");
  presetWrap.className = "preset-row";
  let chosenAvatar = data.avatar || "";
  for (const p of PRESET_AVATARS) {
    const b = document.createElement("button");
    b.className = "preset-av" + (p === chosenAvatar ? " sel" : "");
    const img = document.createElement("img");
    img.src = p;
    img.alt = "";
    b.appendChild(img);
    b.addEventListener("click", () => {
      chosenAvatar = p;
      avatarI.value = p;
      presetWrap.querySelectorAll(".preset-av").forEach((x) => x.classList.toggle("sel", x === b));
    });
    presetWrap.appendChild(b);
  }
  avatarI.addEventListener("input", () => {
    chosenAvatar = avatarI.value.trim();
    presetWrap.querySelectorAll(".preset-av").forEach((x) => x.classList.toggle("sel", x.querySelector("img").src === chosenAvatar));
  });
  field("AVATAR PRESET", presetWrap);

  const panelUrlI = field("PANEL URL (OPTIONAL)", textInput(data.panel_url, "https://…"), true);
  form.appendChild(grid);

  const err = document.createElement("div");
  err.className = "inline-error";
  form.appendChild(err);

  const actions = document.createElement("div");
  actions.className = "form-actions";
  const save = document.createElement("button");
  save.className = "btn primary";
  save.textContent = isEdit ? "Save agent" : "Add agent";
  const cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = "Cancel";
  actions.append(save, cancel);
  if (isEdit) {
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    const del = document.createElement("button");
    del.className = "btn danger";
    del.textContent = "Delete";
    let armed = false;
    del.addEventListener("click", async () => {
      if (!armed) { armed = true; del.textContent = "Confirm delete?"; return; }
      del.disabled = true;
      try {
        const res = await api("/api/agents/" + encodeURIComponent(existing.id), { method: "DELETE" });
        if (!res.ok) throw new Error("relay HTTP " + res.status);
        toast("Agent “" + existing.name + "” deleted");
        await afterAgentMutation(existing.id);
      } catch (e) {
        err.textContent = "Delete failed: " + e.message;
        del.disabled = false;
      }
    });
    actions.append(spacer, del);
  }
  form.appendChild(actions);

  cancel.addEventListener("click", () => {
    crudOpen = false;
    form.remove();
    renderAgentsSettings();
    document.getElementById("agent-add-zone").hidden = false;
  });

  save.addEventListener("click", async () => {
    const name = nameI.value.trim();
    if (!name) { err.textContent = "Name is required."; return; }
    const body = {
      id: isEdit ? existing.id : slugify(name),
      name: name,
      role: roleI.value.trim(),
      color: chosenColor,
      type: typeI.value,
      target: targetI.value.trim(),
      avatar: avatarI.value.trim(),
      panel: !!panelUrlI.value.trim(),
      panel_url: panelUrlI.value.trim(),
    };
    save.disabled = true;
    try {
      const res = await api(isEdit ? "/api/agents/" + encodeURIComponent(existing.id) : "/api/agents", {
        method: isEdit ? "PUT" : "POST",
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        let detail = "relay HTTP " + res.status;
        try { const j = await res.json(); if (j && j.error) detail += " — " + j.error; } catch (e) { /* keep */ }
        throw new Error(detail);
      }
      toast(isEdit ? "Agent “" + name + "” saved" : "Agent “" + name + "” added");
      await afterAgentMutation(null);
    } catch (e) {
      err.textContent = "Save failed: " + e.message;
      save.disabled = false;
    }
  });

  return form;
}

function openAgentForm(row, existing) {
  document.querySelectorAll("#view-settings .agent-form").forEach((f) => f.remove());
  document.getElementById("agent-add-zone").hidden = false;
  renderAgentsSettings();
  const rows = agentsListEl.querySelectorAll(".agent-row");
  const idx = agents.indexOf(existing);
  const form = agentForm(existing);
  if (idx >= 0 && rows[idx]) rows[idx].replaceWith(form);
  else agentsListEl.appendChild(form);
}

document.getElementById("btn-add-agent").addEventListener("click", () => {
  const zone = document.getElementById("agent-add-zone");
  zone.hidden = true;
  const form = agentForm(null);
  zone.parentNode.insertBefore(form, zone);
  form.querySelector("input").focus();
});

async function afterAgentMutation(deletedId) {
  crudOpen = false;
  document.querySelectorAll("#view-settings .agent-form").forEach((f) => f.remove());
  document.getElementById("agent-add-zone").hidden = false;
  try {
    await loadAgents();
    noteRelay(true);
  } catch (e) {
    noteRelay(false);
    agentsErrorEl.textContent = "Could not reload agents: " + e.message;
    return;
  }
  agentsErrorEl.textContent = "";
  buildSidebar();
  buildViews();
  renderAgentsSettings();
  if (deletedId && activeView === "dm-" + deletedId) showView("general");
  else if (activeView !== "settings") showView(activeView);
  updateSidebarAll();
}

// Settings nav item
document.querySelector('.side-item[data-view="settings"]').addEventListener("click", () => showView("settings"));
const libRefreshBtn = document.getElementById("btn-library-refresh");
if (libRefreshBtn) libRefreshBtn.addEventListener("click", () => loadLibrary());
document.querySelectorAll('.side-item[data-view="files"], .side-item[data-view="activity"], .side-item[data-view="tasks"], .side-item[data-view="council"]').forEach((el) => {
  el.addEventListener("click", () => showView(el.dataset.view));
});
const embedDismissBtn = document.getElementById("embed-dismiss");
if (embedDismissBtn) embedDismissBtn.addEventListener("click", () => {
  const n = document.getElementById("embed-note");
  if (n) n.hidden = true;
});

// ---------- setup flow ----------
const setupView = document.getElementById("view-setup");
const shellEl = document.getElementById("shell");
const setupAddressEl = document.getElementById("setup-address");
setupAddressEl.value = relayBase();
setupAddressEl.addEventListener("input", () => {
  settings.relayAddress = setupAddressEl.value.trim() || DEFAULT_RELAY;
  saveSettings();
});
const setupTokenEl = document.getElementById("setup-token");
const setupResultEl = document.getElementById("setup-result");
const setupStartBtn = document.getElementById("setup-start");
let setupTestedToken = null;

async function testSetupToken(token) {
  // Shared by Test connection and Start: Start no longer waits for a
  // separate successful test — it validates on click and walks in.
  setupResultEl.className = "setup-result";
  if (!token) { setupResultEl.textContent = "Enter the relay token first."; setupResultEl.classList.add("err"); setRelayPill("off"); return false; }
  if (/[^\x21-\x7E]/.test(token)) { setupResultEl.textContent = "That is not the real token — it contains mask dots or pasted formatting. Type an access password instead (set one in Settings on a device that is already connected), or paste the token again carefully."; setupResultEl.classList.add("err"); setRelayPill("off"); return false; }
  setupResultEl.textContent = "Testing…";
  try {
    const data = await apiJson("/api/agents", {}, token);
    const n = Array.isArray(data.agents) ? data.agents.length : 0;
    setupTestedToken = token;
    setRelayPill("ok");
    setupResultEl.textContent = "Connected — " + n + " agents found";
    setupResultEl.classList.add("ok");
    return true;
  } catch (e) {
    setupTestedToken = null;
    setRelayPill("off");
    setupResultEl.textContent = "Connection failed (" + e.message + ") — check the token.";
    setupResultEl.classList.add("err");
    return false;
  }
}
document.getElementById("setup-test").addEventListener("click", async () => {
  await testSetupToken(setupTokenEl.value.trim());
});
setupTokenEl.addEventListener("input", () => {
  setupStartBtn.disabled = !setupTokenEl.value.trim();
});
setupTokenEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !setupStartBtn.disabled) setupStartBtn.click();
});
setupStartBtn.addEventListener("click", async () => {
  const token = setupTokenEl.value.trim();
  if (token !== setupTestedToken) {
    const ok = await testSetupToken(token);
    if (!ok) return;
  }
  settings.token = token;
  saveSettings();
  enterApp();
});

// ---------- WAVE 4: custom rooms, search, library, activity, sessions, palette, notifications ----------
let customRooms = [];
function roomBySlug(slug){ return customRooms.find(r=>r.slug===slug)||null; }
function roomLabel(room){
  if(room==="general") return "#general";
  if(room==="council") return "Council";
  if(room && room.indexOf("dm:")===0){ const a=agentById(room.slice(3)); return a?a.name:room.slice(3); }
  if(room && room.indexOf("room:")===0){ const r=roomBySlug(room.slice(5)); return r?("#"+r.name):room; }
  return room||"";
}
function memberAgents(roomObj){ return (roomObj.members||[]).map(id=>agentById(id)).filter(Boolean); }
async function loadRooms(){
  try{ const d=await apiJson("/api/rooms"); customRooms=Array.isArray(d.rooms)?d.rooms:[]; }catch(e){ customRooms=[]; }
  return customRooms;
}
function fmtK(n){ n=Number(n)||0; if(n>=1000) return (Math.round(n/100)/10)+"k"; return String(n); }
function relTime(ts){ const d=new Date(ts); if(isNaN(d)) return ""; const s=Math.max(0,(Date.now()-d.getTime())/1000); if(s<60) return "just now"; if(s<3600) return Math.floor(s/60)+"m ago"; if(s<86400) return Math.floor(s/3600)+"h ago"; return d.toLocaleDateString()+" "+formatTime(ts); }

function buildRoomViews(){
  content.querySelectorAll(".view[data-custom-room]").forEach(el=>el.remove());
  for(const r of customRooms){
    const room="room:"+r.slug;
    const sec=document.createElement("section");
    sec.className="view"; sec.id="view-room-"+r.slug; sec.dataset.room=room; sec.dataset.customRoom=r.slug;
    const head=document.createElement("div"); head.className="view-head";
    const title=document.createElement("span"); title.className="view-title";
    const hash=document.createElement("span"); hash.className="hash-avatar"; hash.textContent="#";
    const tn=document.createElement("span"); tn.textContent=r.name; title.append(hash,tn);
    const sub=document.createElement("span"); sub.className="view-sub room-subtitle";
    const names=memberAgents(r).map(a=>a.name).join(", ");
    sub.textContent="Members: "+names+" · untagged messages go to all members";
    const del=document.createElement("button"); del.className="btn danger room-delete"; del.textContent="Delete room";
    let armed=false;
    del.addEventListener("click", async ()=>{
      if(!armed){ armed=true; del.textContent="Confirm delete?"; return; }
      try{ const res=await api("/api/rooms/"+encodeURIComponent(r.slug),{method:"DELETE"}); if(!res.ok) throw new Error("relay HTTP "+res.status);
        customRooms=customRooms.filter(x=>x.slug!==r.slug); delete roomState[room];
        buildSidebar(); buildViews(); showView("general"); toast("Room deleted");
      }catch(e){ toast("Delete room failed: "+e.message,true); }
    });
    head.append(title,sub,del); sec.appendChild(head);
    const cz=document.createElement("div"); cz.style.display="contents"; cz.innerHTML=chatInnerHTML("message #"+r.name+" — @ to mention a member");
    sec.appendChild(cz); content.appendChild(sec); wireComposer(sec,room);
  }
}

// ----- session bar (DM, hermes only) -----
const sessionState={}; // agentId -> {active, model, usage, lastUsageFetch}
function sessionBarHTML(sec,a){
  const bar=document.createElement("div"); bar.className="session-bar";
  if(a.type!=="hermes"){
    bar.innerHTML='<span class="sb-muted">session: — (not a Hermes agent)</span>';
    return bar;
  }
  bar.innerHTML='<span class="sb-item">session: <b class="sb-session-title">…</b></span>'+
    '<span class="sb-item">model: <b class="sb-model">…</b></span>'+
    '<span class="sb-item sb-ctx"><span class="sb-ctx-text">ctx —</span><span class="ctx-bar"><span class="ctx-bar-fill"></span></span></span>'+
    '<span class="sb-health-warn" hidden>⚠ session nearing the configured context limit — Reset session (in Sessions) starts fresh</span>'+
    '<span class="sb-spacer"></span>'+
    '<button class="btn sb-btn btn-sessions" type="button">Sessions</button>'+
    '<button class="btn sb-btn btn-model" type="button">Model</button>';
  const panel=document.createElement("div"); panel.className="sessions-panel"; panel.hidden=true;
  const wrap=document.createElement("div"); wrap.className="session-wrap"; wrap.append(bar,panel);
  bar.querySelector(".btn-sessions").addEventListener("click",()=>{ panel.hidden=!panel.hidden; if(!panel.hidden) loadSessionsPanel(a,panel); });
  bar.querySelector(".btn-model").addEventListener("click",(e)=>{ e.stopPropagation(); toggleModelMenu(a,bar); });
  return wrap;
}
async function refreshSessionBar(agentId){
  const a=agentById(agentId); if(!a||a.type!=="hermes") return;
  const sec=document.getElementById("view-dm-"+agentId); if(!sec) return;
  const bar=sec.querySelector(".session-bar"); if(!bar) return;
  try{
    const d=await apiJson("/api/agents/"+encodeURIComponent(agentId)+"/sessions");
    sessionState[agentId]=sessionState[agentId]||{}; sessionState[agentId].active=d.active;
    const t=bar.querySelector(".sb-session-title"); if(t) t.textContent=d.active||"—";
  }catch(e){/*ignore*/}
  try{
    const m=await apiJson("/api/agents/"+encodeURIComponent(agentId)+"/model");
    sessionState[agentId]=sessionState[agentId]||{}; sessionState[agentId].model=m.model; sessionState[agentId].available=m.available||[]; sessionState[agentId].combos=m.combos||null; sessionState[agentId].context_length=m.context_length;
    const el=bar.querySelector(".sb-model"); if(el) el.textContent=m.model||"—";
  }catch(e){/*ignore*/}
  refreshUsage(agentId,true);
}
async function refreshUsage(agentId,force){
  const st=sessionState[agentId]=sessionState[agentId]||{};
  const now=Date.now(); if(!force && st.lastUsageFetch && now-st.lastUsageFetch<5000) return;
  if(!st.active) return; st.lastUsageFetch=now;
  const sec=document.getElementById("view-dm-"+agentId); if(!sec) return;
  try{
    const u=await apiJson("/api/agents/"+encodeURIComponent(agentId)+"/sessions/usage?title="+encodeURIComponent(st.active));
    st.usage=u;
    // The meter's basis is the profile's CONFIGURED context_length —
    // labelled as such, because the provider's real window can be
    // smaller (Hermes validates that at run time; the harness cannot
    // query it).
    const txt=sec.querySelector(".sb-ctx-text"); if(txt){ txt.textContent="ctx "+fmtK(u.last_input_tokens)+" / "+fmtK(u.context_length)+" configured"; txt.title="Context used vs the profile's configured window — the provider's real window may be smaller"; }
    const fill=sec.querySelector(".ctx-bar-fill");
    const pct=u.context_length?Math.min(100,(u.last_input_tokens/u.context_length)*100):0;
    if(fill){ fill.style.width=pct+"%"; fill.className="ctx-bar-fill"+(pct>80?" hot":""); }
    const warn=sec.querySelector(".sb-health-warn"); if(warn) warn.hidden=!(u.context_length && pct>=80);
    const hdr=sec.querySelector(".sessions-usage-line"); if(hdr) hdr.textContent="turns "+(u.turns||0)+" · total tokens "+fmtK(u.total_tokens);
  }catch(e){/*ignore*/}
}
async function loadSessionsPanel(a,panel){
  panel.textContent=""; 
  const hdr=document.createElement("div"); hdr.className="sessions-usage-line";
  const ss=sessionState[a.id]&&sessionState[a.id].usage; hdr.textContent=ss?("turns "+(ss.turns||0)+" · total tokens "+fmtK(ss.total_tokens)):"";
  panel.appendChild(hdr);
  const resetRow=document.createElement("div"); resetRow.className="session-reset-row";
  const resetBtn=document.createElement("button"); resetBtn.className="btn sb-btn session-reset"; resetBtn.textContent="Reset session";
  const resetHint=document.createElement("span"); resetHint.className="sb-hint"; resetHint.textContent="Start a fresh DM session — the current one is kept and stays viewable.";
  let resetArmed=false;
  resetBtn.addEventListener("click", async ()=>{ if(!resetArmed){ resetArmed=true; resetBtn.textContent="Confirm reset?"; return; }
    try{ const res=await api("/api/agents/"+encodeURIComponent(a.id)+"/sessions/reset",{method:"POST",body:JSON.stringify({})});
      if(!res.ok){ let msg="relay HTTP "+res.status; try{ const j=await res.json(); if(j&&j.error) msg=j.error; }catch(e){} throw new Error(msg); }
      const d=await res.json(); sessionState[a.id]=sessionState[a.id]||{}; sessionState[a.id].active=d.active;
      toast("Fresh session: "+d.active+" (previous: "+d.previous+")"); refreshSessionBar(a.id); loadSessionsPanel(a,panel);
    }catch(e){ toast("Reset failed: "+e.message,true); resetArmed=false; resetBtn.textContent="Reset session"; } });
  resetRow.append(resetBtn,resetHint); panel.appendChild(resetRow);
  let d; try{ d=await apiJson("/api/agents/"+encodeURIComponent(a.id)+"/sessions"); }catch(e){ panel.appendChild(document.createTextNode("Could not load sessions")); return; }
  sessionState[a.id]=sessionState[a.id]||{}; sessionState[a.id].active=d.active;
  for(const s of (d.sessions||[])){
    const isPending=(d.pending||[]).includes(s.title);
    const row=document.createElement("div"); row.className="session-row";
    const title=document.createElement("span"); title.className="session-title"; title.textContent=s.title; row.appendChild(title);
    const badges=[]; if(s.is_default)badges.push("DEFAULT"); if(s.is_active)badges.push("ACTIVE"); if(isPending)badges.push("PENDING");
    for(const b of badges){ const sp=document.createElement("span"); sp.className="session-badge"; sp.textContent=b; row.appendChild(sp); }
    const meta=document.createElement("span"); meta.className="session-meta"; meta.textContent=(s.messages||0)+" msgs · "+(s.last_active?relTime(s.last_active):""); row.appendChild(meta);
    if(s.id){
      const view=document.createElement("button"); view.className="btn sb-btn session-view"; view.textContent="View";
      view.addEventListener("click",()=>openSessionViewer(a,s.title));
      row.appendChild(view);
    }
    if(!s.is_active){
      const use=document.createElement("button"); use.className="btn sb-btn session-use"; use.textContent="Use";
      use.addEventListener("click", async ()=>{ try{ const res=await api("/api/agents/"+encodeURIComponent(a.id)+"/sessions/active",{method:"POST",body:JSON.stringify({title:s.title})}); if(!res.ok) throw new Error("relay HTTP "+res.status); sessionState[a.id].active=s.title; toast("DM session: "+s.title); refreshSessionBar(a.id); loadSessionsPanel(a,panel); }catch(e){ toast("Switch failed: "+e.message,true); } });
      row.appendChild(use);
    }
    if(!s.is_default && !s.is_active){
      const ren=document.createElement("button"); ren.className="btn sb-btn session-rename"; ren.textContent="Rename";
      ren.addEventListener("click",()=>{
        const inp=document.createElement("input"); inp.className="session-rename-input"; inp.value=s.title;
        const save=document.createElement("button"); save.className="btn sb-btn session-rename-save"; save.textContent="Save";
        save.addEventListener("click", async ()=>{ try{ const res=await api("/api/agents/"+encodeURIComponent(a.id)+"/sessions/rename",{method:"POST",body:JSON.stringify({session_id:s.id,title:inp.value.trim()})}); if(!res.ok){ let msg="relay HTTP "+res.status; try{ const j=await res.json(); if(j&&j.error) msg=j.error; }catch(e){} throw new Error(msg); } loadSessionsPanel(a,panel); refreshSessionBar(a.id); }catch(e){ toast("Rename failed: "+e.message,true); } });
        row.append(inp,save);
      });
      row.appendChild(ren);
      const del=document.createElement("button"); del.className="btn sb-btn danger session-delete"; del.textContent="Delete";
      let armed=false;
      del.addEventListener("click", async ()=>{ if(!armed){armed=true; del.textContent="Confirm?"; return;} try{ const res=await api("/api/agents/"+encodeURIComponent(a.id)+"/sessions",{method:"DELETE",body:JSON.stringify({session_id:s.id})}); if(!res.ok){ let msg="relay HTTP "+res.status; try{ const j=await res.json(); if(j&&j.error) msg=j.error; }catch(e){} throw new Error(msg); } loadSessionsPanel(a,panel); }catch(e){ toast("Delete failed: "+e.message,true); } });
      row.appendChild(del);
    }
    panel.appendChild(row);
  }
  for(const t of (d.pending||[])){
    if((d.sessions||[]).some(s=>s.title===t)) continue;
    const row=document.createElement("div"); row.className="session-row";
    row.innerHTML='<span class="session-title"></span><span class="session-badge">PENDING</span>';
    row.querySelector(".session-title").textContent=t; panel.appendChild(row);
  }
  const nr=document.createElement("div"); nr.className="session-new-row";
  const inp=document.createElement("input"); inp.className="session-new-input"; inp.placeholder="New session title"; inp.type="text";
  const create=document.createElement("button"); create.className="btn sb-btn session-create"; create.textContent="Create";
  create.addEventListener("click", async ()=>{ const title=inp.value.trim(); if(!title) return; try{ const res=await api("/api/agents/"+encodeURIComponent(a.id)+"/sessions",{method:"POST",body:JSON.stringify({title})}); if(!res.ok) throw new Error("relay HTTP "+res.status); toast("Session created: "+title); loadSessionsPanel(a,panel); }catch(e){ toast("Create failed: "+e.message,true); } });
  nr.append(inp,create); panel.appendChild(nr);
  const hint=document.createElement("div"); hint.className="sb-hint"; hint.textContent="New sessions start on your next message."; panel.appendChild(hint);
  const hint2=document.createElement("div"); hint2.className="sb-hint"; hint2.textContent="zenith_harness_session_general (for #general) is fixed and managed automatically."; panel.appendChild(hint2);
  refreshUsage(a.id,true);
}
function toggleModelMenu(a,bar){
  let menu=bar.querySelector(".model-menu"); if(menu){ menu.remove(); return; }
  menu=document.createElement("div"); menu.className="model-menu";
  const render=(combos,current)=>{
    menu.textContent="";
    for(const cb of combos){ const c=cb.name; const b=document.createElement("button"); b.className="model-item"+(c===current?" current":"");
      const nm=document.createElement("span"); nm.textContent=c+(c===current?" · current":""); b.appendChild(nm);
      if(cb.context_length){ const cx=document.createElement("span"); cx.className="combo-ctx"; cx.textContent=fmtK(cb.context_length)+" ctx (configured)"; b.appendChild(cx); }
      b.addEventListener("click", async ()=>{ try{ const res=await api("/api/agents/"+encodeURIComponent(a.id)+"/model",{method:"POST",body:JSON.stringify({combo:c})}); if(!res.ok) throw new Error("relay HTTP "+res.status); const el=bar.querySelector(".sb-model"); if(el) el.textContent=c; if(sessionState[a.id]) sessionState[a.id].model=c; toast("Model: "+c+" (applies to new turns)"); menu.remove(); }catch(e){ toast("Model switch failed: "+e.message,true); } });
      menu.appendChild(b); }
    const note=document.createElement("div"); note.className="model-caveat"; note.textContent="Context figures are the profile's configured window — a provider's real window can be smaller, and Hermes cannot resume sessions created under a different model. If a resumed session errors after a switch, start a fresh session."; menu.appendChild(note);
  };
  const toCombos=(m)=> (m.combos&&m.combos.length)? m.combos : (m.available||[]).map(n=>({name:n, context_length:m.context_length}));
  const st=sessionState[a.id]||{};
  if(st.available) render(toCombos(st), st.model);
  else apiJson("/api/agents/"+encodeURIComponent(a.id)+"/model").then(m=>{ sessionState[a.id]=sessionState[a.id]||{}; sessionState[a.id].available=m.available||[]; sessionState[a.id].combos=m.combos||null; sessionState[a.id].context_length=m.context_length; sessionState[a.id].model=m.model; render(toCombos(m), m.model); }).catch(()=>render([],""));
  bar.appendChild(menu);
}

// ----- search -----
let searchTimer=null;
function wireSearch(){
  const input=document.getElementById("side-search-input"); const panel=document.getElementById("search-results"); const clear=document.getElementById("side-search-clear");
  if(!input) return;
  const close=()=>{ panel.hidden=true; panel.textContent=""; };
  const run=async()=>{
    const q=input.value.trim(); if(q.length<2){ close(); return; }
    try{ const d=await apiJson("/api/search?q="+encodeURIComponent(q)); renderSearchHits(d.hits||[]); }catch(e){ close(); }
  };
  const renderSearchHits=(hits)=>{
    panel.textContent="";
    if(!hits.length){ const el=document.createElement("div"); el.className="search-empty"; el.textContent="no results"; panel.appendChild(el); panel.hidden=false; return; }
    for(const h of hits.slice(0,30)){
      const b=document.createElement("button"); b.className="search-hit";
      const top=document.createElement("span"); top.className="search-hit-top"; top.textContent=roomLabel(h.room)+" · "+authorName(h.author)+" · "+formatTime(h.ts);
      const sn=document.createElement("span"); sn.className="search-hit-snippet"; sn.textContent=h.snippet||"";
      b.append(top,sn);
      b.addEventListener("click",()=>{ close(); input.value=""; const view=viewForRoom(h.room); if(view){ showView(view); setTimeout(()=>scrollToMessage(h.room,h.id),80); } });
      panel.appendChild(b);
    }
    panel.hidden=false;
  };
  input.addEventListener("input",()=>{ clearTimeout(searchTimer); searchTimer=setTimeout(run,300); });
  input.addEventListener("keydown",(e)=>{ if(e.key==="Enter"){ clearTimeout(searchTimer); run(); } if(e.key==="Escape"){ input.value=""; close(); } });
  if(clear) clear.addEventListener("click",()=>{ input.value=""; close(); input.focus(); });
}
function scrollToMessage(room,mid){
  const section=sectionFor(room); if(!section) return;
  const box=section.querySelector(".messages"); if(!box) return;
  const el=[...box.querySelectorAll(".msg")].find(w=>w.dataset.mid===String(mid)); if(!el) return;
  if(typeof el.scrollIntoView==="function") el.scrollIntoView({block:"center"});
  el.classList.add("flash"); setTimeout(()=>el.classList.remove("flash"),1300);
}

// ----- library -----
async function loadLibrary(){
  const zone=document.getElementById("library-list"); if(!zone) return;
  zone.textContent="Loading…";
  try{
    const d=await apiJson("/api/library"); const entries=d.entries||[];
    zone.textContent="";
    if(!entries.length){ const el=document.createElement("div"); el.className="empty-note"; el.textContent="// no files yet"; zone.appendChild(el); return; }
    for(const e of entries){
      const row=document.createElement("div"); row.className="library-row";
      if(e.is_image){ const img=document.createElement("img"); img.className="library-thumb"; img.alt=e.name; attachmentUrl({stored:e.stored,name:e.name}).then(u=>{ img.src=u; }).catch(()=>{}); row.appendChild(img); }
      const main=document.createElement("span"); main.className="library-main";
      const nm=document.createElement("span"); nm.className="library-name"; nm.textContent=e.name;
      const meta=document.createElement("span"); meta.className="library-meta";
      if(e.orphan){ row.classList.add("library-orphan"); meta.textContent=humanSize(e.size)+" · agent output · not attached to a message · "+(e.ts?new Date(e.ts).toLocaleString():""); }
      else meta.textContent=humanSize(e.size)+" · "+roomLabel(e.room)+" · "+authorName(e.author)+" · "+(e.ts?new Date(e.ts).toLocaleString():"");
      main.append(nm,meta); row.appendChild(main);
      const dl=document.createElement("button"); dl.className="btn library-download"; dl.textContent="Download";
      dl.addEventListener("click",()=>downloadAttachment({stored:e.stored,name:e.name,size:e.size}));
      row.appendChild(dl); zone.appendChild(row);
    }
  }catch(err){ zone.textContent="Could not load library: "+err.message; }
}

// ----- activity -----
// ----- approvals (Hermes approval forwarding) -----
// When a Hermes run pauses on a protected action, the relay registers
// the gateway prompt and the transcript note carries its approval_id.
// The note renders as a decidable card; the owner's tap is forwarded
// to Hermes by the relay and the resumed run's reply lands in the
// transcript. Records come from GET /api/approvals, polled with the
// room cycle; a browser notification fires for each NEW pending card.
let approvalsById = {};
let approvalsSig = "";
let approvalsPrimed = false;
const seenApprovalIds = new Set();

function fmtCountdown(ms) {
  if (ms <= 0) return "expired";
  const s = Math.ceil(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? m + ":" + String(r).padStart(2, "0") : r + "s";
}

function notifyApproval(rec) {
  if (!settings.notify) return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const a = agentById(rec.agent);
  const name = a ? a.name : rec.agent;
  try {
    const n = new Notification(name + " needs an approval", {
      body: name + " wants to " + (rec.what || "perform a protected action") + " — open the harness to decide.",
    });
    n.onclick = () => { try { window.focus(); } catch (e) {} const v = viewForRoom(rec.room); if (v) showView(v); };
  } catch (e) { /* notifications are best-effort */ }
}

async function loadApprovals() {
  try {
    const d = await apiJson("/api/approvals");
    const list = d.approvals || [];
    const next = {};
    for (const rec of list) {
      next[rec.id] = rec;
      if (rec.status === "pending") {
        if (approvalsPrimed && !seenApprovalIds.has(rec.id)) notifyApproval(rec);
        seenApprovalIds.add(rec.id);
      }
    }
    approvalsById = next;
    approvalsPrimed = true;
    const sig = list.map((r) => r.id + ":" + r.status + ":" + (r.decision || "")).join(",");
    if (sig !== approvalsSig) {
      approvalsSig = sig;
      const room = roomForView(activeView);
      if (room && list.some((r) => r.room === room)) {
        // Card state lives outside the transcript, whose signature
        // gate in refreshRoom would skip the re-render — paint the
        // cached messages directly so a decision shows instantly.
        const section = sectionFor(room);
        const st = stateFor(room);
        if (section && st.messages) renderMessages(section, st.messages);
        else refreshRoom(room);
      }
      if (activeView === "activity") loadActivity();
    }
  } catch (e) { /* approvals are additive; stay silent on failure */ }
}

function approvalCardEl(m, rec) {
  const a = agentById(rec.agent);
  const name = a ? a.name : rec.agent;
  const card = document.createElement("div");
  card.className = "appr-card st-" + rec.status;
  card.dataset.apprId = rec.id;
  const head = document.createElement("div");
  head.className = "appr-head";
  head.appendChild(avatarEl(a || { name: name }, "sm"));
  const title = document.createElement("span");
  title.className = "appr-title";
  title.textContent = name + " needs an approval";
  const pill = document.createElement("span");
  pill.className = "appr-pill";
  pill.textContent = rec.status === "pending" ? "waiting for you"
    : rec.status === "decided" ? (rec.decision === "approve" ? "approved" : "denied")
    : rec.status;
  head.append(title, pill);
  card.appendChild(head);
  const what = document.createElement("div");
  what.className = "appr-what";
  what.textContent = name + " wants to " + (rec.what || "perform a protected action") + ".";
  card.appendChild(what);
  if (rec.description) {
    const desc = document.createElement("div");
    desc.className = "appr-desc";
    desc.textContent = rec.description;
    card.appendChild(desc);
  }
  const foot = document.createElement("div");
  foot.className = "appr-foot";
  if (rec.status === "pending") {
    const approve = document.createElement("button");
    approve.className = "appr-btn appr-approve";
    approve.textContent = "Approve";
    approve.addEventListener("click", () => decideApproval(rec.id, "approve", card));
    const deny = document.createElement("button");
    deny.className = "appr-btn appr-deny";
    deny.textContent = "Deny";
    deny.addEventListener("click", () => decideApproval(rec.id, "deny", card));
    const count = document.createElement("span");
    count.className = "appr-count";
    count.dataset.exp = String(Math.round((rec.expires_at || 0) * 1000));
    count.textContent = "expires in " + fmtCountdown(Number(count.dataset.exp) - Date.now());
    foot.append(approve, deny, count);
  } else {
    const s = document.createElement("span");
    s.className = "appr-state";
    if (rec.status === "decided") s.textContent = rec.decision === "approve" ? "You approved — " + name + " is resuming…" : "You denied — Hermes blocked the action.";
    else if (rec.status === "expired") s.textContent = "Expired unanswered — Hermes blocked the action.";
    else if (rec.status === "completed") s.textContent = rec.decision === "deny" ? "Denied — the run finished without doing it." : "Approved — the run finished; the reply is below.";
    else s.textContent = "The decision landed, but the resumed reply could not be collected.";
    foot.appendChild(s);
  }
  card.appendChild(foot);
  return card;
}

async function decideApproval(id, decision, cardEl) {
  if (cardEl) cardEl.querySelectorAll(".appr-btn").forEach((b) => { b.disabled = true; });
  try {
    const res = await api("/api/approvals/" + encodeURIComponent(id) + "/decide", {
      method: "POST", body: JSON.stringify({ decision }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || ("relay HTTP " + res.status));
    toast(decision === "approve" ? "Approval sent — the run is resuming" : "Denial sent");
  } catch (e) {
    toast("Decision failed: " + e.message, true);
  }
  await loadApprovals();
  const room = roomForView(activeView);
  if (room) refreshRoom(room);
}

function renderActivityApprovals(box, list) {
  box.textContent = "";
  if (!list.length) {
    const el = document.createElement("div");
    el.className = "empty-note";
    el.textContent = "No approvals yet";
    box.appendChild(el);
    return;
  }
  const ordered = [...list].sort((x, y) => (x.status === "pending" ? 0 : 1) - (y.status === "pending" ? 0 : 1) || y.created_at - x.created_at);
  for (const rec of ordered.slice(0, 12)) {
    const a = agentById(rec.agent);
    const name = a ? a.name : rec.agent;
    const row = document.createElement("div");
    row.className = "activity-row activity-approval ap-" + rec.status;
    row.appendChild(avatarEl(a || { name: name }, "sm"));
    const main = document.createElement("span");
    main.className = "activity-main";
    if (rec.status === "pending") main.textContent = name + " · " + roomLabel(rec.room) + " · wants to " + (rec.what || "perform a protected action") + " · ";
    else main.textContent = name + " · " + roomLabel(rec.room) + " · " + rec.status + (rec.decision ? " (" + rec.decision + ")" : "") + " · " + (rec.what || "") + " · " + relTime(new Date((rec.decided_at || rec.created_at) * 1000).toISOString());
    if (rec.status === "pending") {
      const count = document.createElement("span");
      count.className = "appr-count";
      count.dataset.exp = String(Math.round((rec.expires_at || 0) * 1000));
      count.textContent = "expires in " + fmtCountdown(Number(count.dataset.exp) - Date.now());
      main.appendChild(count);
    }
    row.appendChild(main);
    const v = viewForRoom(rec.room);
    if (v) {
      const open = document.createElement("button");
      open.className = "view-tab";
      open.textContent = "Open";
      open.addEventListener("click", () => showView(v));
      row.appendChild(open);
    }
    box.appendChild(row);
  }
}

setInterval(() => {
  document.querySelectorAll(".appr-count").forEach((el) => {
    const left = Number(el.dataset.exp || 0) - Date.now();
    el.textContent = left > 0 ? "expires in " + fmtCountdown(left) : "expired";
    el.classList.toggle("urgent", left > 0 && left < 60000);
  });
}, 1000);

async function loadActivity(){
  const now=document.getElementById("activity-now"); const last=document.getElementById("activity-last"); const tg=document.getElementById("activity-telegram"); const oc=document.getElementById("activity-outcomes");
  if(!now) return;
  try{
    const d=await apiJson("/api/activity");
    now.textContent="";
    const running=d.running||[];
    const queued=d.queued||[];
    if(!running.length && !queued.length){ const el=document.createElement("div"); el.className="empty-note"; el.textContent="All agents idle"; now.appendChild(el); }
    for(const q of queued){
      const a=agentById(q.agent); const row=document.createElement("div"); row.className="activity-row activity-queued";
      row.appendChild(avatarEl(a||{name:q.agent},"sm"));
      const main=document.createElement("span"); main.className="activity-main";
      main.textContent=(a?a.name:q.agent)+" · "+roomLabel(q.room)+" · queued — waiting for the current run in "+(q.session||"this session")+" to finish ("+(q.waiting||1)+" waiting)";
      row.appendChild(main); now.appendChild(row);
    }
    for(const r of running){
      const a=agentById(r.agent); const row=document.createElement("div"); row.className="activity-row";
      row.appendChild(avatarEl(a||{name:r.agent},"sm"));
      const main=document.createElement("span"); main.className="activity-main";
      const started=r.started_at?new Date(r.started_at).getTime():Date.now();
      main.textContent=(a?a.name:r.agent)+" · "+roomLabel(r.room)+" · "+(r.session||"")+" · ";
      const el2=document.createElement("span"); el2.className="activity-elapsed"; el2.dataset.started=String(started); el2.textContent=fmtElapsed(Date.now()-started);
      main.appendChild(el2); row.appendChild(main);
      const stop=document.createElement("button"); stop.className="stop-btn activity-stop"; stop.textContent="■ stop";
      stop.addEventListener("click",()=>stopAgent(r.room,r.agent)); row.appendChild(stop); now.appendChild(row);
    }
    if(last){ last.textContent=""; const lr=d.last_reply||{};
      for(const id of Object.keys(lr)){ const a=agentById(id); const row=document.createElement("div"); row.className="activity-row"; row.textContent=(a?a.name:id)+" — "+relTime(lr[id])+" ("+new Date(lr[id]).toLocaleString()+")"; last.appendChild(row); }
      if(!Object.keys(lr).length){ last.textContent="No replies yet"; }
    }
    if(tg){ const en=d.telegram_mirror&&d.telegram_mirror.enabled; tg.textContent=en?"Telegram mirror: on":"Telegram mirror: off — destination not configured"; }
    const ap=document.getElementById("activity-approvals");
    if(ap){ try{ const ad=await apiJson("/api/approvals"); renderActivityApprovals(ap, ad.approvals||[]); }catch(e){ /* keep the section as-is */ } }
    if(oc){ oc.textContent=""; const outs=d.outcomes||[];
      if(!outs.length){ const el=document.createElement("div"); el.className="empty-note"; el.textContent="No failures or approvals recorded"; oc.appendChild(el); }
      for(const o of outs){
        const a=agentById(o.agent); const row=document.createElement("div"); row.className="activity-row activity-outcome oc-"+(o.kind||"error");
        const icon=document.createElement("span"); icon.className="outcome-icon";
        icon.textContent= o.kind==="approval" ? "⏸" : o.kind==="timeout" ? "◷" : o.kind==="stopped" ? "■" : "✖";
        const main=document.createElement("span"); main.className="activity-main";
        main.textContent=(a?a.name:(o.agent||"agent"))+(o.room?" · "+roomLabel(o.room):"")+" · "+(o.detail||o.kind||"")+" · "+(o.ts?relTime(o.ts):"");
        row.append(icon,main); oc.appendChild(row);
      }
    }
  }catch(e){ now.textContent="Could not load activity: "+e.message; }
}
setInterval(()=>{ if(activeView==="activity") loadActivity();
  document.querySelectorAll(".activity-elapsed").forEach(el=>{ const s=Number(el.dataset.started||0); if(s) el.textContent=fmtElapsed(Date.now()-s); });
},2000);

// ----- create room modal -----
function wireCreateRoom(){
  const btn=document.getElementById("btn-create-room"); const modal=document.getElementById("room-modal"); if(!btn||!modal) return;
  const membersEl=document.getElementById("room-members"); const nameEl=document.getElementById("room-name-input");
  const open=()=>{ membersEl.textContent="";
    for(const a of agents){ if(a.type==="webpanel") continue;
      const lab=document.createElement("label"); lab.className="check-line";
      const cb=document.createElement("input"); cb.type="checkbox"; cb.className="room-member-check"; cb.value=a.id;
      lab.append(cb,document.createTextNode(" "+a.name)); membersEl.appendChild(lab); }
    modal.hidden=false; nameEl.value=""; nameEl.focus(); };
  btn.addEventListener("click",open);
  document.getElementById("room-cancel").addEventListener("click",()=>{ modal.hidden=true; });
  document.getElementById("room-create").addEventListener("click", async ()=>{
    const name=nameEl.value.trim(); const members=[...membersEl.querySelectorAll(".room-member-check:checked")].map(c=>c.value);
    if(!name){ toast("Room name is required",true); return; }
    if(!members.length){ toast("Pick at least one member",true); return; }
    try{ const res=await api("/api/rooms",{method:"POST",body:JSON.stringify({name,members})}); if(!res.ok) throw new Error("relay HTTP "+res.status);
      const room=await res.json(); customRooms.push(room); modal.hidden=true; buildSidebar(); buildViews(); showView("room-"+room.slug); toast("Room created: "+room.name);
    }catch(e){ toast("Create room failed: "+e.message,true); }
  });
}

// ----- command palette -----
let paletteSel=0; let paletteItems=[];
function fuzzyMatch(q,text){ q=q.toLowerCase(); text=text.toLowerCase(); let qi=0,score=0,prev=-2; for(let i=0;i<text.length&&qi<q.length;i++){ if(text[i]===q[qi]){ score+=(i===prev+1?3:1); prev=i; qi++; } } return qi===q.length?score:-1; }
function paletteCatalog(){
  const items=[{label:"#general",sub:"room",run:()=>showView("general")}];
  for(const r of customRooms) items.push({label:"#"+r.name,sub:"room",run:()=>showView("room-"+r.slug)});
  for(const a of agents) items.push({label:a.name,sub:"DM",run:()=>showView("dm-"+a.id)});
  for(const e of EMBEDS) items.push({label:e.name,sub:e.section==="coding"?"coding agent":"AI chat",run:()=>selectEmbed(e.id)});
  items.push({label:"Settings",sub:"view",run:()=>showView("settings")});
  items.push({label:"Files",sub:"view",run:()=>showView("files")});
  items.push({label:"Activity",sub:"view",run:()=>showView("activity")});
  items.push({label:"Tasks",sub:"view",run:()=>showView("tasks")});
  items.push({label:"Council",sub:"view",run:()=>showView("council")});
  items.push({label:"Catch me up",sub:"action",run:()=>openCatchup()});
  items.push({label:"New room",sub:"action",run:()=>{ const b=document.getElementById("btn-create-room"); if(b) b.click(); }});
  items.push({label:"Search messages",sub:"action",run:()=>{ const i=document.getElementById("side-search-input"); if(i) i.focus(); }});
  return items;
}
function openPalette(){ const p=document.getElementById("palette"); if(!p) return; p.hidden=false; const inp=document.getElementById("palette-input"); inp.value=""; renderPalette(""); inp.focus(); }
function closePalette(){ const p=document.getElementById("palette"); if(p) p.hidden=true; }
function renderPalette(q){
  const list=document.getElementById("palette-list"); if(!list) return;
  const scored=paletteCatalog().map(it=>({it,s:fuzzyMatch(q,it.label)})).filter(x=>x.s>=0).sort((x,y)=>y.s-x.s);
  paletteItems=scored.map(x=>x.it); paletteSel=Math.min(paletteSel,Math.max(0,paletteItems.length-1)); if(paletteSel<0)paletteSel=0;
  list.textContent="";
  paletteItems.forEach((it,i)=>{ const b=document.createElement("button"); b.className="palette-item"+(i===paletteSel?" sel":""); b.textContent=it.label+" — "+it.sub;
    b.addEventListener("click",()=>{ closePalette(); it.run(); }); list.appendChild(b); });
}
function wirePalette(){
  const inp=document.getElementById("palette-input"); if(!inp) return;
  inp.addEventListener("input",()=>{ paletteSel=0; renderPalette(inp.value.trim()); });
  inp.addEventListener("keydown",(e)=>{
    if(e.key==="ArrowDown"){ e.preventDefault(); paletteSel=Math.min(paletteSel+1,paletteItems.length-1); renderPalette(inp.value.trim()); }
    else if(e.key==="ArrowUp"){ e.preventDefault(); paletteSel=Math.max(paletteSel-1,0); renderPalette(inp.value.trim()); }
    else if(e.key==="Enter"){ e.preventDefault(); const it=paletteItems[paletteSel]; if(it){ closePalette(); it.run(); } }
    else if(e.key==="Escape"){ closePalette(); }
  });
}
document.addEventListener("keydown",(e)=>{
  const mod=e.ctrlKey||e.metaKey;
  if(mod && (e.key==="k"||e.key==="K")){ e.preventDefault(); const p=document.getElementById("palette"); if(p&&p.hidden) openPalette(); else closePalette(); return; }
  if(mod && /^[1-5]$/.test(e.key)){
    const order=["general",...agents.map(a=>"dm-"+a.id),...customRooms.map(r=>"room-"+r.slug)];
    const target=order[Number(e.key)-1]; if(target){ e.preventDefault(); showView(target); }
    return;
  }
  if(e.key==="Escape"){ closePalette(); const m=document.getElementById("room-modal"); if(m) m.hidden=true; const cm=document.getElementById("catchup-modal"); if(cm) cm.hidden=true; const sm=document.getElementById("session-modal"); if(sm) sm.hidden=true; }
});

// ----- notifications -----
function maybeNotify(room,prevUnread,messages){
  try{
    const st=stateFor(room); if(!(st.unread>prevUnread)) return;
    if(viewForRoom(room)===activeView) return;
    if(!settings.notify) return;
    if(typeof Notification==="undefined") return;
    if(Notification.permission!=="granted") return;
    const fresh=messages.filter(m=>m.author!=="resi"); const lastM=fresh[fresh.length-1]; if(!lastM) return;
    const n=new Notification(authorName(lastM.author),{body:(lastM.text||"").slice(0,120)});
    if(n) n.onclick=()=>{ try{ window.focus(); }catch(e){} const v=viewForRoom(room); if(v) showView(v); };
  }catch(e){/* jsdom / unsupported */}
}
function wireNotifySetting(){
  const el=document.getElementById("set-notify"); if(!el) return;
  el.checked=!!settings.notify;
  el.addEventListener("change", async ()=>{
    settings.notify=el.checked; saveSettings();
    if(el.checked && typeof Notification!=="undefined" && Notification.permission==="default"){ try{ await Notification.requestPermission(); }catch(e){} }
  });
}

// ---------- WAVE 5: task board, catch-up, council, session viewer ----------

// ----- task board -----
let tasksCache = [];
let taskFilter = "all"; // agent id or "all"
let taskEditingId = null;

async function loadTasks() {
  try {
    const d = await apiJson("/api/tasks");
    tasksCache = Array.isArray(d.tasks) ? d.tasks : [];
    noteRelay(true);
  } catch (e) { noteRelay(false); return; }
  renderTaskFilters();
  renderTasks();
}

function renderTaskFilters() {
  const zone = document.getElementById("task-filters");
  if (!zone) return;
  zone.textContent = "";
  const mk = (id, label) => {
    const b = document.createElement("button");
    b.className = "task-chip" + (taskFilter === id ? " active" : "");
    b.textContent = label;
    b.addEventListener("click", () => { taskFilter = id; renderTaskFilters(); renderTasks(); });
    zone.appendChild(b);
  };
  mk("all", "All agents");
  for (const a of agents) mk(a.id, a.name);
}

const TASK_COLUMNS = [["todo", "TO DO"], ["doing", "DOING"], ["review", "REVIEW"], ["done", "DONE"]];

function taskCard(t) {
  const a = agentById(t.agent_id);
  const card = document.createElement("div");
  card.className = "task-card";
  card.dataset.taskId = t.id;
  const head = document.createElement("div");
  head.className = "task-card-head";
  head.appendChild(avatarEl(a || { name: t.agent_id, color: "", avatar: "" }, "sm"));
  const an = document.createElement("span");
  an.className = "task-agent";
  an.textContent = a ? a.name : t.agent_id;
  const upd = document.createElement("span");
  upd.className = "task-updated";
  upd.textContent = t.updated_at ? relTime(t.updated_at) : "";
  head.append(an, upd);
  card.appendChild(head);
  const title = document.createElement("div");
  title.className = "task-title";
  title.textContent = t.title;
  card.appendChild(title);
  if (t.detail) {
    const det = document.createElement("div");
    det.className = "task-detail";
    det.textContent = t.detail;
    card.appendChild(det);
  }
  if (t.status === "review" && t.result_excerpt) {
    const ex = document.createElement("div");
    ex.className = "task-excerpt";
    ex.textContent = t.result_excerpt;
    card.appendChild(ex);
  }
  if (t.note) {
    const nt = document.createElement("div");
    nt.className = "task-note";
    nt.textContent = t.note;
    card.appendChild(nt);
  }
  const acts = document.createElement("div");
  acts.className = "task-actions";
  const mkBtn = (label, cls, fn) => {
    const b = document.createElement("button");
    b.className = "btn sb-btn " + cls;
    b.textContent = label;
    b.addEventListener("click", fn);
    acts.appendChild(b);
    return b;
  };
  if (t.status === "todo" || t.status === "review") mkBtn("Run", "task-run", () => runTask(t.id));
  if (t.status === "doing") {
    const run = a && (a.type === "hermes");
    if (run) mkBtn("Stop", "task-stop", () => stopAgent("dm:" + t.agent_id, t.agent_id));
    const w = document.createElement("span");
    w.className = "task-working";
    w.textContent = "working…";
    acts.appendChild(w);
  }
  if (t.status === "review") mkBtn("Mark done", "task-done", () => updateTask(t.id, { status: "done" }));
  if (t.status === "done") mkBtn("Reopen", "task-reopen", () => updateTask(t.id, { status: "todo" }));
  if (t.status !== "doing") {
    mkBtn("Edit", "task-edit", () => openTaskForm(t));
    let armed = false;
    const del = mkBtn("Delete", "task-delete danger", async () => {
      if (!armed) { armed = true; del.textContent = "Confirm?"; return; }
      try {
        const res = await api("/api/tasks/" + encodeURIComponent(t.id), { method: "DELETE" });
        if (!res.ok) throw new Error("relay HTTP " + res.status);
        toast("Task deleted");
        loadTasks();
      } catch (e) { toast("Delete failed: " + e.message, true); }
    });
  }
  card.appendChild(acts);
  return card;
}

function renderTasks() {
  const board = document.getElementById("task-board");
  if (!board) return;
  board.textContent = "";
  const visible = tasksCache.filter((t) => taskFilter === "all" || t.agent_id === taskFilter);
  for (const [status, label] of TASK_COLUMNS) {
    const col = document.createElement("div");
    col.className = "task-col";
    col.dataset.status = status;
    const h = document.createElement("div");
    h.className = "task-col-h";
    const items = visible.filter((t) => t.status === status);
    h.textContent = label + " · " + items.length;
    col.appendChild(h);
    if (!items.length) {
      const el = document.createElement("div");
      el.className = "empty-note";
      el.textContent = "// empty";
      col.appendChild(el);
    }
    for (const t of items) col.appendChild(taskCard(t));
    board.appendChild(col);
  }
}

function openTaskForm(existing) {
  const form = document.getElementById("task-form");
  if (!form) return;
  const sel = document.getElementById("task-agent");
  sel.textContent = "";
  for (const a of agents) {
    const o = document.createElement("option");
    o.value = a.id;
    o.textContent = a.name;
    sel.appendChild(o);
  }
  taskEditingId = existing ? existing.id : null;
  document.getElementById("task-form-title").textContent = existing ? "EDIT TASK" : "NEW TASK";
  sel.value = existing ? existing.agent_id : (taskFilter !== "all" ? taskFilter : (agents[0] || {}).id || "");
  document.getElementById("task-title").value = existing ? existing.title : "";
  document.getElementById("task-detail").value = existing ? (existing.detail || "") : "";
  form.hidden = false;
  document.getElementById("task-title").focus();
}

function closeTaskForm() {
  const form = document.getElementById("task-form");
  if (form) form.hidden = true;
  taskEditingId = null;
}

async function saveTaskForm(ev) {
  if (ev) ev.preventDefault();
  const agentId = document.getElementById("task-agent").value;
  const title = document.getElementById("task-title").value.trim();
  const detail = document.getElementById("task-detail").value.trim();
  if (!title) { toast("Task title is required", true); return; }
  try {
    let res;
    if (taskEditingId) {
      res = await api("/api/tasks/" + encodeURIComponent(taskEditingId), { method: "PUT", body: JSON.stringify({ agent_id: agentId, title, detail }) });
    } else {
      res = await api("/api/tasks", { method: "POST", body: JSON.stringify({ agent_id: agentId, title, detail }) });
    }
    if (!res.ok) {
      let msg = "relay HTTP " + res.status;
      try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (e) { /* keep */ }
      throw new Error(msg);
    }
    closeTaskForm();
    toast(taskEditingId ? "Task updated" : "Task created");
    loadTasks();
  } catch (e) { toast("Save failed: " + e.message, true); }
}

async function updateTask(id, fields) {
  try {
    const res = await api("/api/tasks/" + encodeURIComponent(id), { method: "PUT", body: JSON.stringify(fields) });
    if (!res.ok) throw new Error("relay HTTP " + res.status);
    loadTasks();
  } catch (e) { toast("Update failed: " + e.message, true); }
}

async function runTask(id) {
  try {
    const res = await api("/api/tasks/" + encodeURIComponent(id) + "/run", { method: "POST", body: JSON.stringify({}) });
    if (!res.ok) {
      let msg = "relay HTTP " + res.status;
      try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (e) { /* keep */ }
      throw new Error(msg);
    }
    toast("Task dispatched — watch the board or the agent's DM");
    loadTasks();
  } catch (e) { toast("Run failed: " + e.message, true); }
}

// ----- catch me up -----
const LS_CATCHUP_KEY = "za-last-catchup";
function lastCatchupMs() {
  const v = Number(localStorage.getItem(LS_CATCHUP_KEY));
  return v && !isNaN(v) ? v : Date.now() - 24 * 3600 * 1000;
}

async function openCatchup() {
  const modal = document.getElementById("catchup-modal");
  const body = document.getElementById("catchup-body");
  const meta = document.getElementById("catchup-meta");
  if (!modal || !body) return;
  modal.hidden = false;
  body.textContent = "Summarizing what you missed…";
  if (meta) meta.textContent = "";
  const since = lastCatchupMs();
  try {
    const d = await apiJson("/api/catchup", { method: "POST", body: JSON.stringify({ since_ts: new Date(since).toISOString() }) });
    if (d.empty) {
      body.textContent = "Nothing new since " + new Date(since).toLocaleString() + " — you're all caught up.";
      if (meta) meta.textContent = "0 new messages";
    } else {
      body.innerHTML = renderMarkdown(d.summary || "");
      const parts = Object.keys(d.counts || {}).map((r) => roomLabel(r) + " " + d.counts[r]);
      if (meta) meta.textContent = (d.message_total || 0) + " messages · " + parts.join(" · ") + (d.truncated ? " · (window truncated)" : "");
    }
    try { localStorage.setItem(LS_CATCHUP_KEY, String(Date.now())); } catch (e) { /* ignore */ }
  } catch (e) {
    body.textContent = "Catch-up failed: " + e.message + " — the summarizer may be busy; try again in a moment.";
  }
}

function markAllRead() {
  for (const room of allRooms()) {
    const st = stateFor(room);
    if (st.messages.length) st.seenId = st.messages[st.messages.length - 1].id;
    st.unread = 0;
    updateSidebarRow(room);
  }
  updateSectionAggregates();
  toast("All rooms marked read");
}

// ----- council -----
let councilSig = "";
let councilRunning = {}; // agentId -> true (from /api/activity)

function councilAgents() { return agents.filter((a) => a.type === "hermes"); }

async function refreshCouncil() {
  let messages;
  try {
    messages = await fetchTranscript("council");
    noteRelay(true);
  } catch (e) { noteRelay(false); return; }
  try {
    const act = await apiJson("/api/activity");
    councilRunning = {};
    for (const r of act.running || []) if (r.room === "council") councilRunning[r.agent] = true;
  } catch (e) { /* keep last */ }
  const sig = transcriptSig(messages) + "|" + Object.keys(councilRunning).sort().join(",");
  if (sig === councilSig) return;
  councilSig = sig;
  renderCouncil(messages);
}

function renderCouncil(messages) {
  const zone = document.getElementById("council-rounds");
  if (!zone) return;
  zone.textContent = "";
  const cols = councilAgents();
  if (!messages.length) {
    const el = document.createElement("div");
    el.className = "empty-note";
    el.textContent = "// no council questions yet — ask below";
    zone.appendChild(el);
    return;
  }
  // Group into rounds: each Resi message opens a round; agent replies
  // and system notes attach to the round they follow.
  const rounds = [];
  let cur = null;
  for (const m of messages) {
    if (m.author === "resi") { cur = { q: m, replies: {}, notes: [] }; rounds.push(cur); }
    else if (cur) {
      if (m.author === "system") cur.notes.push(m);
      else (cur.replies[m.author] = cur.replies[m.author] || []).push(m);
    }
  }
  rounds.forEach((round, ri) => {
    const isLast = ri === rounds.length - 1;
    const q = document.createElement("div");
    q.className = "council-q";
    const qt = document.createElement("span");
    qt.className = "council-q-text";
    qt.textContent = round.q.text || "";
    const qm = document.createElement("span");
    qm.className = "council-q-meta";
    qm.textContent = "You · " + formatTime(round.q.ts);
    q.append(qt, qm);
    zone.appendChild(q);
    const row = document.createElement("div");
    row.className = "council-cols";
    for (const a of cols) {
      const col = document.createElement("div");
      col.className = "council-col";
      col.dataset.agent = a.id;
      const head = document.createElement("div");
      head.className = "council-col-head";
      head.appendChild(avatarEl(a, "sm"));
      const nm = document.createElement("span");
      nm.textContent = a.name;
      head.appendChild(nm);
      const running = !!councilRunning[a.id];
      if (running && isLast) {
        const stop = document.createElement("button");
        stop.className = "stop-btn council-stop";
        stop.textContent = "■ stop";
        stop.addEventListener("click", () => stopAgent("council", a.id));
        head.appendChild(stop);
      }
      col.appendChild(head);
      const replies = round.replies[a.id] || [];
      if (!replies.length) {
        const w = document.createElement("div");
        w.className = "council-wait";
        w.textContent = running && isLast ? "thinking…" : "—";
        col.appendChild(w);
      }
      for (const m of replies) {
        const bub = document.createElement("div");
        bub.className = "council-msg" + (m.streaming ? " streaming" : "");
        bub.innerHTML = renderMarkdown(m.text || "");
        col.appendChild(bub);
        if (m.tools && m.tools.length) col.appendChild(buildToolsBlock(m));
      }
      row.appendChild(col);
    }
    zone.appendChild(row);
    for (const n of round.notes) {
      const el = document.createElement("div");
      el.className = "msg-system";
      el.textContent = n.text || "";
      zone.appendChild(el);
    }
  });
  const sc = zone.closest(".council-scroll");
  if (sc) sc.scrollTop = sc.scrollHeight;
}

async function sendCouncil() {
  const inp = document.getElementById("council-input");
  if (!inp) return;
  const text = inp.value.trim();
  if (!text) return;
  try {
    const res = await api("/api/council", { method: "POST", body: JSON.stringify({ text }) });
    if (!res.ok) {
      let msg = "relay HTTP " + res.status;
      try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (e) { /* keep */ }
      throw new Error(msg);
    }
    inp.value = "";
    councilSig = "";
    refreshCouncil();
  } catch (e) { toast("Council failed: " + e.message, true); }
}

// ----- session transcript viewer -----
async function openSessionViewer(a, title) {
  const modal = document.getElementById("session-modal");
  const body = document.getElementById("session-modal-body");
  const head = document.getElementById("session-modal-title");
  if (!modal || !body) return;
  if (head) head.textContent = (a ? a.name : "") + " · " + title;
  body.textContent = "Loading…";
  modal.hidden = false;
  try {
    const d = await apiJson("/api/agents/" + encodeURIComponent(a.id) + "/sessions/" + encodeURIComponent(title) + "/messages");
    body.textContent = "";
    const msgs = d.messages || [];
    if (!msgs.length) {
      const el = document.createElement("div");
      el.className = "empty-note";
      el.textContent = "// no stored messages in this session yet";
      body.appendChild(el);
    }
    for (const m of msgs) {
      const row = document.createElement("div");
      row.className = "sv-msg " + (m.role === "user" ? "sv-user" : "sv-assistant");
      const meta = document.createElement("div");
      meta.className = "msg-meta";
      meta.textContent = (m.role === "user" ? "Resi" : a.name) + (m.ts ? " · " + formatTime(m.ts) : "");
      const bub = document.createElement("div");
      bub.className = "sv-bubble";
      if (m.role === "assistant") bub.innerHTML = renderMarkdown(m.text || "");
      else bub.textContent = m.text || "";
      row.append(meta, bub);
      body.appendChild(row);
    }
    if (d.truncated) {
      const el = document.createElement("div");
      el.className = "empty-note";
      el.textContent = "// showing the last 200 messages";
      body.appendChild(el);
    }
  } catch (e) {
    body.textContent = "Could not load this session: " + e.message;
  }
}

function wireWave5() {
  const nt = document.getElementById("btn-new-task");
  if (nt) nt.addEventListener("click", () => openTaskForm(null));
  const form = document.getElementById("task-form");
  if (form) form.addEventListener("submit", saveTaskForm);
  const tc = document.getElementById("task-cancel");
  if (tc) tc.addEventListener("click", closeTaskForm);
  const cu = document.getElementById("btn-catchup");
  if (cu) cu.addEventListener("click", openCatchup);
  const cc = document.getElementById("catchup-close");
  if (cc) cc.addEventListener("click", () => { document.getElementById("catchup-modal").hidden = true; });
  const cm = document.getElementById("catchup-markread");
  if (cm) cm.addEventListener("click", markAllRead);
  const cs = document.getElementById("council-send");
  if (cs) cs.addEventListener("click", sendCouncil);
  const ci = document.getElementById("council-input");
  if (ci) ci.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); sendCouncil(); } });
  const sc = document.getElementById("session-modal-close");
  if (sc) sc.addEventListener("click", () => { document.getElementById("session-modal").hidden = true; });
}

// ---------- app startup + polling ----------
let started = false;
async function enterApp() {
  setupView.classList.remove("active");
  setupView.style.display = "none";
  shellEl.hidden = false;
  setTokenEl.value = settings.token;
  try {
    await loadAgents();
    noteRelay(true);
  } catch (e) {
    noteRelay(false);
  }
  await loadRooms();
  buildSidebar();
  buildEmbeds();
  buildViews();
  renderAgentsSettings();
  wireSearch();
  wireCreateRoom();
  wirePalette();
  wireNotifySetting();
  wireComposer(document.getElementById("view-general"), "general");
    decorateChatHeads();
  showView("general");
  updateSidebarAll();
  if (!started) {
    started = true;
    // Active room: fast poll (2 s).
    loadApprovals();
    setInterval(() => {
      const room = roomForView(activeView);
      if (room) refreshRoom(room);
      if (activeView === "tasks") loadTasks();
      if (activeView === "council") refreshCouncil();
      loadApprovals();
    }, 2000);
    // Previews + unread + relay health: slower cycle (10 s) over all rooms.
    setInterval(async () => {
      for (const room of allRooms()) {
        if (room !== roomForView(activeView)) await refreshRoom(room, true);
      }
      // Pick up agent-registry changes made elsewhere — but never
      // clobber an open CRUD form.
      if (!crudOpen) {
        try {
          const before = agentsSig;
          await loadAgents();
          noteRelay(true);
          if (agentsSig !== before) {
            buildSidebar();
            buildViews();
            renderAgentsSettings();
            if (activeView !== "settings") showView(activeView);
            updateSidebarAll();
          }
        } catch (e) { noteRelay(false); }
      }
    }, 10000);
  }
}


// ---------- Lumi Loader (boot splash) ----------
// Started exactly once from the startup block at the bottom of this
// file (document load only: first entry + reload). Room/DM switching
// goes through showView() and never touches it. Markup lives in
// index.html (#lumiLoader), styles at the end of app.css; a failsafe
// timer next to the markup clears the splash even if this file fails.
const LUMI_MIN_MS = 2000;
const LUMI_FORCE_MS = 7000;
const LUMI_BUBBLE_LINES = [
  "Waking up the agents…",
  "Rounding up the crew…",
  "Everyone's here — say hi!",
];
const LUMI_STATUS_LINES = [
  "Connecting to relay…",
  "Loading agents…",
  "Almost ready…",
];
function startLumiLoader() {
  const el = document.getElementById("lumiLoader");
  if (!el) return { finish() {} };
  const bubbleText = document.getElementById("lumiBubbleText");
  const statusText = document.getElementById("lumiStatus");
  const t0 = performance.now();
  let stage = 0;
  let gone = false;
  const stageTimer = setInterval(() => {
    stage = Math.min(stage + 1, LUMI_BUBBLE_LINES.length - 1);
    if (bubbleText) bubbleText.textContent = LUMI_BUBBLE_LINES[stage];
    if (statusText) statusText.textContent = LUMI_STATUS_LINES[stage];
    if (stage >= LUMI_BUBBLE_LINES.length - 1) clearInterval(stageTimer);
  }, 680);
  function remove() {
    if (gone) return;
    gone = true;
    clearInterval(stageTimer);
    el.classList.add("lumi-done");
    setTimeout(() => { el.remove(); }, 500);
  }
  const forceTimer = setTimeout(remove, LUMI_FORCE_MS);
  function finish() {
    clearTimeout(forceTimer);
    const wait = Math.max(0, LUMI_MIN_MS - (performance.now() - t0));
    setTimeout(remove, wait);
  }
  return { finish };
}

wireSectionToggles();
applySectionStates();
wireWave5();

/* Lumi Loader: boot-only splash — started here, at document load,
   and nowhere else. showView() room/DM navigation never replays it. */
const lumi = startLumiLoader();
if (settings.token) {
  setRelayPill("ok");
  const entered = enterApp();
  const loaded = document.readyState === "complete"
    ? Promise.resolve()
    : new Promise((r) => window.addEventListener("load", r, { once: true }));
  Promise.all([entered, loaded]).then(() => lumi.finish(), () => lumi.finish());
} else {
  setRelayPill("warn");
  setupView.classList.add("active");
  setupView.style.display = "flex";
  setupTokenEl.focus();
  lumi.finish();
}
