<div align="center">

# Zenith Agents

### Semua agent Resi, dalam satu window Windows.

Satu aplikasi desktop ringan (Tauri + Rust) untuk ngobrol dengan
Focalors (Muse), Kei, Luna, dan STA (Hermes) tanpa pindah-pindah
aplikasi — termasuk room grup `#general` dengan semantik @tag / SILENT.

![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-blue)
![Built with Tauri + Rust](https://img.shields.io/badge/built%20with-Tauri%20%2B%20Rust-orange)

</div>

> [!WARNING]
> **This is an unofficial, personal project.** It is not made by Meta
> and is not affiliated with Meta or Nous Research. "Muse" is a
> trademark of Meta. The Focalors pane in this app only opens Meta's
> official [muse.ai](https://muse.ai) in a native webview — the app
> cannot read, inject into, or automate that page (the webview is
> deliberately given no IPC access at all). Read the source before
> you trust it.

---

## Status: Spike S1

Ini **kerangka** (spike), bukan rilis:

- ✅ Window frameless + titlebar custom, sidebar rooms/agents, tab views
- ✅ Panel Focalors sebagai **child webview** muse.ai (Tauri multi-webview,
  feature `unstable`), direktori data persisten sendiri
- ✅ Registry agent: menambah agent = satu entri konfigurasi
  (`AGENTS` di `src/app.js` + `registry()` di `crates/zenith-core`)
- ⏳ Relay ke Hermes (API server) — belum terhubung; semua composer
  di UI spike ini nonaktif dan ditandai jujur sebagai belum terhubung

Detail spike, batasan, dan langkah verifikasi Windows: **SPIKE-S1.md**.
PRD produk: `~/workspace/agent-relay-prd/PRD.md` (di workspace pemilik).

## Keamanan (desain)

- Dua tingkat kepercayaan: hanya UI lokal (`main`) yang boleh memanggil
  Rust lewat IPC; webview remote (muse.ai) tidak punya capability sama sekali.
- Tidak ada kredensial di aplikasi ini, tidak ada eksekusi lokal,
  tidak ada koneksi keluar di spike ini.
- Nanti (v1): app desktop hanya memegang satu kredensial relay,
  disimpan di Windows Credential Manager; token agent tidak pernah
  meninggalkan VPS.

## Build (Windows, lewat GitHub Actions)

GUI Tauri tidak bisa di-compile di Linux tanpa library GUI, jadi build
Windows berjalan di `.github/workflows/build-windows.yml`
(`windows-latest`): test `zenith-core` → `tauri build` → artifact
**Zenith-Agents-Windows** (NSIS installer + exe portable).

Lokal (bagian murni saja, bisa di OS mana pun):

```bash
cargo test -p zenith-core
```
