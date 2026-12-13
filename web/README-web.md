# Zenith Harness — web client

Plain HTML/CSS/JS, no bundler: `index.html`, `app.css`, `app.js`.

## How it's served

The relay serves this folder at **`/app`** on the relay origin
(e.g. `http://100.106.88.107:8790/app`). Because the client and the API
share an origin, there is no CORS and no configurable address: every
request goes to `location.origin` with an `X-Relay-Token` header.

The only credential is the relay token. On first run (no token in
`localStorage` key `za-settings`) the client shows the setup screen:
paste the token → **Test connection** (a real `GET /api/agents`) →
**Start**. The token can later be changed in Settings, and
**Log out / reset** clears it and returns to setup.

## Where the data comes from

`GET /api/agents` is the ONLY source of the agent list — the sidebar,
mention autocomplete, per-agent colors/avatars and the DM views are all
built from it and rebuilt after any Settings → Agents change
(POST/PUT/DELETE `/api/agents`). Transcripts come from
`GET /api/transcript?room=general|dm:<agentId>` (active room polled
every 2 s; all rooms every 10 s for sidebar previews + unread badges),
sending is `POST /api/send`.

## Panel agents and the iframe caveat

Agents with `panel: true` get a **Panel** tab next to their DM that
embeds `panel_url` in an `<iframe>`. Some sites — notably muse.ai —
send `X-Frame-Options` / CSP `frame-ancestors` headers and refuse to be
iframed, so in a browser the panel can stay blank. **That is expected
on web.** The panel pane therefore carries the note "This panel can't
be embedded in a browser — it works in the desktop app" plus an
*Open in new tab* button. In the Tauri desktop app the same frontend
shows the panel in a native child webview, which is not subject to
framing headers.

## Reuse in the desktop app

This frontend is written to be reused as the Tauri app's UI: same
design (terminal aesthetic, Zenith sidebar), same API contract. The
desktop shell only swaps the settings storage (native settings file
instead of `localStorage`) and the panel implementation (native
webview instead of the iframe).
