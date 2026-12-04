# Spike S1 — Kerangka Zenith Agents + Eksperimen Multi-Webview

**Tanggal:** 5 Des 2026 · **Status:** scaffold lokal selesai, **belum** terverifikasi di Windows.
**Acuan:** PRD `~/workspace/agent-relay-prd/PRD.md` §5 (arsitektur), §7 (fitur v1), §10 S1.
**Tidak dilakukan (sesuai batas tugas):** push GitHub, pembuatan repo remote, perubahan
apa pun pada `~/workspace/muse-desktop/` (hanya dibaca/dijadikan pola + ikon disalin).

## Yang dibangun

```
zenith-agents/
├─ Cargo.toml                  workspace: crates/zenith-core + src-tauri
├─ package.json                @tauri-apps/cli ^2 (untuk workflow build)
├─ README.md                   termasuk disclaimer unofficial
├─ .github/workflows/build-windows.yml   artifact "Zenith-Agents-Windows"
├─ crates/zenith-core/         Rust murni: registry agent (roster v1) + 5 unit test
├─ src/                        frontend tanpa bundler (index.html, app.css, app.js)
└─ src-tauri/
   ├─ Cargo.toml               tauri 2 + features ["tray-icon", "unstable"], profil rilis ramping
   ├─ tauri.conf.json          "Zenith Agents", app.zenith-agents.unofficial, v0.1.0,
   │                           1 window "main", decorations: false, bundle NSIS
   ├─ capabilities/main.json   HANYA window "main" yang punya IPC
   ├─ icons/icon.png           (dari muse-desktop)
   └─ src/main.rs              titlebar/tray + perintah focalors_show / focalors_hide / agent_registry
```

Keputusan adaptasi dari muse-desktop v0.3.0:

- **Dipertahankan:** pola dua tingkat kepercayaan (webview remote tanpa IPC; hanya UI
  lokal yang boleh memanggil Rust), profil rilis `opt-level="s"/lto/strip`, tray icon,
  konfigurasi bundle NSIS, workflow Actions Windows.
- **Tidak dibawa:** crate `muse-bridge` (exec lokal — bukan produk ini), Easy Mode
  Cloudflare tunnel, UI panel lama, plugin dialog (tidak dibutuhkan lagi).
- **Baru:** crate murni `zenith-core` menggantikan peran "bagian yang bisa dites di
  Linux" yang dulu dipegang muse-bridge — isinya registry agent, bukan exec.

## UI (spike)

- Window frameless + titlebar custom: nama app, tombol minimize / maximize / close
  lewat Tauri window API (`data-tauri-drag-region` untuk drag). Close = sembunyi ke
  tray (dihandle Rust lewat `CloseRequested`), keluar beneran dari menu tray.
- Sidebar: room `#general` di atas; daftar agent dirender dari array konfigurasi
  **`AGENTS` di `src/app.js`** — Focalors, Kei, Luna, STA, masing-masing dengan dot
  status placeholder (abu-abu = "belum diketahui", karena relay belum terhubung).
  Oiru tidak ada. Menambah agent = 1 entri di `AGENTS` + 1 entri di
  `registry()` Rust (syarat registry PRD §14.3).
- Views: `#general` (2 bubble contoh yang **dilabeli jelas "DEMO UI"**, composer
  nonaktif + catatan relay belum terhubung), satu view DM per agent Hermes
  (placeholder jujur, tanpa pesan contoh), dan view Focalors.
- Tidak ada panggilan relay/NATS/API, tidak ada kredensial, tidak ada exec lokal.

## Multi-webview: pendekatan yang DIPAKAI (bukan fallback)

Panel Focalors adalah **child webview sungguhan** di jendela utama yang sama:

- Rust: `Window::add_child(WebviewBuilder::new("focalors", WebviewUrl::External(muse.ai))
  .data_directory(<app_data>/focalors-webview), pos, size)` — API di balik feature
  Cargo **`unstable`** (sesuai riset PRD §3.4).
- **Lazy creation:** webview dibuat pada pertama kali tab Focalors dibuka
  (perintah async `focalors_show`), bukan saat startup — perintahnya async karena
  dokumentasi Tauri memperingatkan pembuatan webview dari command sinkron bisa
  deadlock di Windows (isu WebView2).
- **Geometri custom:** JS mengukur `getBoundingClientRect()` dari `#focalors-slot`
  dan mengirim (x, y, width, height) logis ke Rust; Rust `set_position`/`set_size`
  + `show`. Tab lain aktif → `focalors_hide`. Resize jendela → sinkron ulang
  (debounce 80 ms). Child webview adalah layer native di atas DOM, jadi
  show/hide disiplin ini wajib — tidak ada z-index CSS untuknya.
- **Persistensi sesi:** `data_directory` khusus di bawah app data dir aplikasi;
  di Windows itu menjadi User Data Folder WebView2 sendiri, sehingga login
  muse.ai seharusnya bertahan antar-restart (ini persis yang harus dibuktikan
  di laptop, lihat langkah berikutnya).
- **Keamanan:** label `focalors` tidak muncul di capability mana pun →
  halaman muse.ai tidak punya akses IPC sama sekali (pola muse-desktop).

API yang dipakai diverifikasi terhadap source crate `tauri` yang ter-vendor
lokal (2.12.5: `add_child` ter-gate `#[cfg(all(desktop, feature = "unstable"))]`,
`WebviewBuilder::data_directory`, `Webview::set_position/set_size/show/hide`).
Lockfile scaffold ini resolve ke **tauri 2.13.0** — sesuai rekomendasi pin PRD.

Fallback WebviewWindow terpisah **tidak** dipakai: tidak ada hambatan API yang
memaksanya di tahap kode. Fallback baru relevan bila di Windows nanti login
muse.ai patah (popup OAuth/passkey) — itu kegagalan runtime, bukan API.

## Verifikasi (di VM Linux ini)

| Cek | Hasil |
|---|---|
| `cargo test -p zenith-core` | ✅ 5/5 lulus (roster tepat 4 agent, Oiru absen, ID unik, profile Hermes konsisten, serialisasi) |
| `node --check src/app.js` | ✅ bersih |
| JSON `tauri.conf.json`, `capabilities/main.json`, `package.json` | ✅ valid |
| `cargo check -p zenith-agents` | ❌ **gagal di `gdk-sys`, persis batasan yang sudah dikenal**: `The system library gdk-3.0 required by crate gdk-sys was not found` (pkg-config, gdk-3.0.pc tidak ada di VM ini). Kegagalan terjadi saat meng-compile dependency GUI — **sebelum** type-check `main.rs`. |

Konsekuensi jujurnya: **`main.rs` belum pernah lolos type-check compiler di
mana pun.** Penggunaan API-nya sudah dicocokkan manual ke source Tauri
(lihat atas), tapi verifikasi compiler pertama adalah build Actions di
Windows — persis pola muse-desktop dulu (build Actions pertamanya juga
menangkap error sungguhan yang harus diperbaiki).

## Belum terverifikasi (jangan dianggap sudah bisa)

1. Compile + jalan di Windows (installer NSIS + portable exe).
2. Login muse.ai di dalam WebView2: popup OAuth, passkey, persistensi
   sesi antar-restart app — **kriteria lulus S1 yang sesungguhnya**.
3. Geometri child webview saat maximize/DPI scaling >100% di laptop Resi.
4. Perilaku tray + hide-on-close di Windows.

## Langkah berikutnya (persis)

1. Buat repo GitHub baru `zenith-agents` (terpisah dari muse-desktop —
   keputusan Resi), push scaffold ini.
2. Jalankan workflow **Build Zenith Agents (Windows)**; perbaiki error
   compile yang muncul (harapkan iterasi, seperti muse-desktop dulu).
3. Download artifact **Zenith-Agents-Windows**, install di laptop Resi.
4. Tes S1 sungguhan di laptop: buka tab Focalors → login muse.ai →
   tutup app → buka lagi → sesi masih login? Pindah-pindah tab dan
   resize/maximize: panel mengikuti area konten dan hilang saat tab lain aktif?
5. Uji SETIAP fungsi end-to-end di build laptop nyata sebelum menyebut
   spike ini lulus (aturan tetap Resi) — bukan hanya CI hijau.
6. Setelah itu: S5 (proto relay) begitu API server Hermes aktif oleh Kei.


## Addendum — UI aligned to approved mockup (2026-12-05)

The scaffold UI (`src/index.html`, `src/app.css`, `src/app.js`) was aligned to
the mockup design Resi approved in the `zenith-agents-mockup` Space
(PRD §7 bullet "UI mengikuti mockup yang disetujui Resi"):

- **All UI text is now English** — labels, roles, placeholders, notes, and
  code comments (previously Indonesian). `lang="en"` on the document.
- **Minimal sidebar:** ROOMS (#general), AGENTS (from the `AGENTS` config
  array, status dots), a Settings entry, and one small muted line
  "Relay: not connected" at the bottom. No cost/budget panel, no STOP
  button, no filler sections.
- **Dense spacing:** chat padding 14–16px, compact view headers (10px 16px),
  composer pinned to the bottom, content hugs the top — no large empty gaps.
- **Honest placeholders, shortened:** #general and DM views now carry a single
  compact line ("No messages yet — the relay is not connected." /
  "Relay not connected — DMs with X will appear here once Hermes is live.")
  plus the disabled composer. The two demo-conversation bubbles were removed —
  no fake conversations in the real app scaffold.
- **Settings view added** (matches the approved mockup): narrow column
  (max-width 520px) of compact rows — Relay address field (disabled,
  placeholder "zenith_vps via Tailscale"), Telegram mirror / Auto-refresh /
  Notifications toggles (flip visually), "Wipe session" button (disabled
  placeholder), "Add agent" row (disabled placeholder, registry future).
- Untouched: frameless titlebar, Focalors child-webview logic and geometry
  sync, two-trust-level capabilities, the AGENTS registry pattern in JS
  and Rust.

Checks re-run after the alignment:

| Check | Result |
|---|---|
| `node --check src/app.js` | ✅ clean |
| JSON `tauri.conf.json`, `capabilities/main.json`, `package.json` | ✅ valid |
| `cargo test -p zenith-core` | ✅ 5/5 passed |
| Grep over `src/` for Indonesian strings / STOP / budget | ✅ none remain |

## Relay wiring (desktop side) — 2026-12-05

The desktop app is now wired to the relay service (built in parallel).
Contract: base URL default `http://100.106.88.107:8790` (zenith_vps over
Tailscale), header `X-Relay-Token` on every request,
`GET /api/transcript?room=general|dm:kei|dm:luna|dm:sta` →
`{messages:[{id, ts, author, text}]}`, `POST /api/send {room, text}`.

**Settings persistence (Rust).** Two new commands in
`src-tauri/src/main.rs`, registered in the invoke handler and documented
in `capabilities/main.json` (local "main" window only — the two-trust
pattern is unchanged): `load_settings` / `save_settings` read/write
`settings.json` in the app data dir (`{relay_address, relay_token}`,
plain JSON — same trust level as the Focalors session data beside it;
missing/corrupt file → empty settings, not an error). In Settings, the
Relay address and Relay token rows are now real editable fields (token
is a password input), saved automatically (400 ms debounce) and applied
immediately. Frontend defaults live in `src/app.js`:
`RELAY_ADDRESS_DEFAULT = "http://100.106.88.107:8790"`,
`RELAY_TOKEN_DEFAULT = ""` (placeholder — the real default token is
filled in by the parent agent; a token saved via Settings always wins).
Telegram mirror / Notifications toggles remain visual-only; Wipe
session / Add agent remain disabled; Auto-refresh is functional (below).

**Chat wiring (`src/app.js`).** Every chat view (#general + one DM per
Hermes agent) carries `data-room` (`general`, `dm:kei`, …) and shares
one code path:

- On view open and every 2 s while a chat view is active (gated by the
  Auto-refresh toggle, default ON), the room's transcript is fetched and
  rendered: Resi's messages right-aligned, agents left-aligned with
  name + time, `system` as a small centered muted line. Message text is
  inserted via `textContent` (no HTML injection). Re-render happens only
  when the signature (message count + last message id) changes, and
  scroll is pinned to the bottom only if the user was already there.
  An actually-empty transcript shows a small muted "No messages yet."
- Composer (Enter or Send) POSTs `{room, text}`, clears the input,
  disables itself while the POST is in flight, and refreshes the room
  immediately on success. On any fetch/POST failure the view shows ONE
  inline line — "Relay unreachable — check Tailscale connection and
  Settings." — which disappears on the next success. No alert spam.
- Sidebar status: a successful fetch marks the relay line
  "Relay: connected" with a green dot and turns the Hermes agents' dots
  green; failure reverts them to grey / "not connected". Focalors' dot
  turns green once its webview has been shown at least once (it is not a
  relay room — `dm:focalors` is never requested).
- The old "relay is not connected" placeholder lines are gone.

**CSP choice (`src-tauri/tauri.conf.json`).** `csp` was `null`; it is
now `default-src 'self'; connect-src 'self'
http://100.106.88.107:8790 http://*:8790; script-src 'self';
style-src 'self'; img-src 'self' data:`. Rationale: the relay address is
user-configurable, but CSP host patterns cannot express the Tailscale
CGNAT range (100.64.0.0/10) — so the least broad working option is the
exact default relay origin plus a host wildcard **restricted to port
8790**. No WebSocket source is needed (the desktop only polls HTTP).
The same rationale is noted in a comment in `main.rs`.

Checks re-run after the wiring:

| Check | Result |
|---|---|
| `node --check src/app.js` | ✅ clean |
| JSON `tauri.conf.json`, `capabilities/main.json`, `package.json` | ✅ valid |
| `cargo test -p zenith-core` | ✅ 5/5 passed |

**Not verified:** `main.rs` still has never been compiler type-checked
on this VM (`cargo check` dies at `gdk-sys` before reaching it — the
new commands follow the existing command/serde patterns exactly, and
serde/serde_json were already dependencies). End-to-end behaviour
against the real relay (polling, send, error line, settings surviving a
restart, CSP not blocking the fetch in WebView2) is verified on the
Windows build + laptop, like the rest of S1.
