# Zenith Harness

**All your agents, in one window.**

Zenith Harness is a lightweight desktop app (Tauri + Rust) for talking to a personal household of AI agents without switching applications: Nanaly (Muse, through Meta's official muse.ai panel), and Kei, Luna, and STA (Hermes agents running on a private server), plus group rooms with @tag semantics.

> [!WARNING]
> **This is an unofficial, personal project.** It is not made by Meta and is not affiliated with Meta or Nous Research. "Muse" is a trademark of Meta. The Nanaly pane only opens Meta's official [muse.ai](https://muse.ai) in a native webview — the app cannot read, inject into, or automate that page (the webview is deliberately given no IPC access at all). Read the source before you trust it.

---

## Features

- **Agent rooms** — group rooms and per-agent DMs, built entirely from the relay's agent registry (`GET /api/agents`); adding an agent is a config change, not a code change
- **Task board** — per-agent tasks you can create, assign, and run
- **Catch me up** — a summary of what happened while you were away
- **Council mode** — one question goes to every Hermes agent; each answers independently in its own session
- **Session transcript viewer** — read-only history of an agent's stored Hermes sessions
- **Streaming replies, reactions, edits, swipe-to-reply, attachments, voice notes, command palette, file library, activity view**
- **Embedded web apps** — coding-agent and AI-chat sites in the sidebar, each with its own persistent login
- **System tray** — closing the window hides to tray; quit from the tray menu

## Architecture

- The frontend in `src/` is the same client that runs as the live web version, adapted for desktop: the relay base URL is configurable (default: a Tailscale address) instead of same-origin.
- The relay (on a private server) owns the agent registry, transcripts, rooms, tasks, council, and dispatch to the Hermes agents. Agent credentials never leave the server; the desktop app only holds the relay token the user enters on first run, stored in local storage on that device.
- `crates/zenith-core` is pure Rust (agent registry types) and is unit-tested without any GUI libraries.

## Security notes

- **No embedded secrets.** No token, password, or API key ships in this repository or the built app. On first run you enter your relay address and token; both are stored locally on your device only.
- **Two trust levels.** Only the local main window may call Rust over IPC (see `src-tauri/capabilities/main.json`). The Nanaly child webview loading muse.ai has no capability entry at all — no IPC, no commands, no file access. You log in directly to Meta.
- **Content Security Policy** restricts connections to the relay origin pattern (port 8790) and frames to HTTPS embeds.
- The default relay address is a Tailscale (100.64.0.0/10) address, reachable only inside the owner's tailnet. Change it in Settings → Relay to point at your own relay.

## Build

Windows builds run in GitHub Actions (`.github/workflows/build-windows.yml`): it tests `zenith-core`, generates the icon set, runs `tauri build`, and uploads the NSIS installer plus portable exe as the **Zenith-Harness-Windows** artifact.

Local development:

```bash
npm install
npm run tauri dev     # needs the Tauri prerequisites for your OS
cargo test -p zenith-core   # pure-Rust core tests, runs anywhere
```

## Status

Desktop port of the live web client (v0.2.0). The web client and relay are in daily use; the desktop shell adds the native Nanaly webview, tray behaviour, and persistent per-embed logins.
