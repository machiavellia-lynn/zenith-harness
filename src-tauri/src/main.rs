// Zenith Agents — proses utama (Rust/Tauri). SPIKE S1.
//
// Dua tingkat kepercayaan, meniru pola muse-desktop yang sudah terbukti:
// - Jendela "main": UI lokal Zenith Agents (sidebar, room, DM). Satu-satunya
//   permukaan yang boleh bicara ke Rust lewat IPC (lihat
//   capabilities/main.json).
// - Child webview "focalors": memuat https://muse.ai RESMI (Meta) sebagai
//   child webview di jendela yang sama (API multi-webview Tauri,
//   feature `unstable`). Label itu SENGAJA tidak ada di capability mana
//   pun — halaman Meta tidak mendapat akses IPC, perintah, maupun file
//   apa pun dari aplikasi ini. Login diketik langsung ke Meta.
//
// Belum ada di spike ini (sengaja): kredensial bawaan apa pun dan
// eksekusi lokal apa pun. Tidak ada bridge exec seperti muse-desktop.
//
// Relay (ditambahkan setelah S1): UI lokal sekarang bicara HTTP ke
// relay service (GET /api/transcript, POST /api/send, header
// X-Relay-Token) — fetch-nya dari halaman lokal ini, bukan dari Rust.
// Rust hanya menyediakan persistensi pengaturan (load_settings /
// save_settings -> settings.json di app data dir). CSP di
// tauri.conf.json membuka connect-src ke origin relay: CSP tidak bisa
// mengekspresikan range CIDR Tailscale (100.64.0.0/10) sebagai pola
// host, jadi pilihan paling sempit yang tetap jalan untuk alamat
// relay yang bisa dikonfigurasi adalah origin default persis
// (http://100.106.88.107:8790) + wildcard host yang dibatasi port
// (http://*:8790). WebSocket tidak dipakai.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::webview::WebviewBuilder;
use tauri::{LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};

struct AppState {
    /// Child webview Focalors; `None` sampai tab Focalors pertama dibuka
    /// (lazy-load — panel agent tidak dimuat sebelum diminta, PRD §3.5).
    focalors: Mutex<Option<Webview>>,
}

fn focalors_data_dir(app: &tauri::AppHandle) -> PathBuf {
    // Direktori data WebView2 khusus panel Focalors, di bawah app data
    // dir aplikasi. Isinya = sesi login muse.ai penuh; persistensi
    // direktori inilah yang membuat login bertahan antar-restart
    // (yang diuji di S1 pada laptop Windows).
    app.path()
        .app_data_dir()
        .expect("app data dir")
        .join("focalors-webview")
}

/// Tampilkan panel Focalors pada posisi/ukuran (koordinat logis jendela)
/// yang diberikan UI. Membuat child webview pada panggilan pertama.
///
/// ASYNC bukan hiasan: dokumentasi Tauri memperingatkan pembuatan
/// webview dari command sinkron bisa deadlock di Windows (isu WebView2),
/// jadi perintah ini async dan UI memanggilnya lewat invoke biasa.
#[tauri::command]
async fn focalors_show(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, Arc<AppState>>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let pos = LogicalPosition::new(x, y);
    let size = LogicalSize::new(width.max(50.0), height.max(50.0));
    let mut slot = state.focalors.lock().unwrap();
    if let Some(wv) = slot.as_ref() {
        wv.set_position(pos).map_err(|e| e.to_string())?;
        wv.set_size(size).map_err(|e| e.to_string())?;
        wv.show().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let dir = focalors_data_dir(&app);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let url: tauri::Url = "https://muse.ai".parse().map_err(|e| format!("{e}"))?;
    let builder = WebviewBuilder::new("focalors", WebviewUrl::External(url)).data_directory(dir);
    let wv = window
        .add_child(builder, pos, size)
        .map_err(|e| e.to_string())?;
    *slot = Some(wv);
    Ok(())
}

/// Sembunyikan panel Focalors (tab lain sedang aktif). No-op bila
/// webview belum pernah dibuat.
#[tauri::command]
fn focalors_hide(state: tauri::State<'_, Arc<AppState>>) -> Result<(), String> {
    if let Some(wv) = state.focalors.lock().unwrap().as_ref() {
        wv.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Registry agent sisi Rust (zenith-core) — sumber kebenaran roster
/// untuk kode Rust/relay nanti. Frontend spike ini memakai cerminannya
/// di `src/app.js` (`AGENTS`).
#[tauri::command]
fn agent_registry() -> Vec<zenith_core::AgentDef> {
    zenith_core::registry()
}

/// Pengaturan desktop yang persisten. Disimpan sebagai JSON polos di
/// `settings.json` dalam app data dir (tingkat kepercayaan yang sama
/// dengan data sesi Focalors di sebelahnya). String kosong = "belum
/// diisi" — nilai default sungguhan diterapkan di frontend (app.js).
#[derive(serde::Serialize, serde::Deserialize, Default)]
struct RelaySettings {
    relay_address: String,
    relay_token: String,
}

fn settings_path(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("app data dir")
        .join("settings.json")
}

/// Baca settings.json; file tidak ada / rusak -> pengaturan kosong
/// (bukan error — pertama kali jalan memang belum ada file).
#[tauri::command]
fn load_settings(app: tauri::AppHandle) -> RelaySettings {
    std::fs::read_to_string(settings_path(&app))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

#[tauri::command]
fn save_settings(app: tauri::AppHandle, settings: RelaySettings) -> Result<(), String> {
    let path = settings_path(&app);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            focalors_show,
            focalors_hide,
            agent_registry,
            load_settings,
            save_settings
        ])
        .setup(|app| {
            app.manage(Arc::new(AppState {
                focalors: Mutex::new(None),
            }));

            // Tray: ikon + menu sederhana. Menutup jendela = sembunyi
            // ke tray (app agent memang untuk menyala seharian);
            // keluar beneran lewat menu tray.
            use tauri::menu::{Menu, MenuItem};
            use tauri::tray::TrayIconBuilder;
            let open_i = MenuItem::with_id(app, "open", "Buka Zenith Agents", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Keluar", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_i, &quit_i])?;
            TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Zenith Agents")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            if let Some(w) = app.get_webview_window("main") {
                let w2 = w.clone();
                w.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = w2.hide();
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Zenith Agents gagal jalan");
}
