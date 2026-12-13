//! zenith-core — bagian Zenith Harness yang murni Rust (tanpa Tauri/GUI).
//!
//! Isinya sekarang: registry agent. Daftar ini adalah sumber kebenaran
//! sisi Rust untuk roster v1; sisi frontend punya cerminannya di
//! `src/app.js` (`AGENTS`). Menambah agent baru (mis. Oiru setelah
//! migrasi ke Hermes selesai) = menambah satu entri di `registry()`
//! di sini + satu entri di `AGENTS` di frontend. Tidak ada perubahan
//! kode logika.
//!
//! Sengaja TIDAK berisi: koneksi relay/NATS/API (itu spike S5),
//! kredensial apa pun, dan eksekusi lokal apa pun.

use serde::Serialize;

/// Cara sebuah agent dijangkau dari app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum AgentKind {
    /// Panel webview (muse.ai) — tanpa IPC, tanpa adapter relay di v1.
    WebviewPanel,
    /// Profile Hermes di zenith_vps, dipanggil relay lewat API server.
    HermesProfile,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentDef {
    /// ID stabil milik relay/app (bukan alamat server).
    pub id: &'static str,
    pub name: &'static str,
    /// Label peran untuk sidebar.
    pub role: &'static str,
    pub kind: AgentKind,
    /// Nama profile Hermes (hanya untuk `AgentKind::HermesProfile`).
    pub hermes_profile: Option<&'static str>,
}

/// Roster v1. Oiru SENGAJA tidak ada di sini (di luar v1, lihat PRD §14.3);
/// menambahkannya nanti cukup dengan satu entri baru.
pub fn registry() -> Vec<AgentDef> {
    vec![
        AgentDef {
            id: "focalors",
            name: "Nanaly",
            role: "Muse · panel web",
            kind: AgentKind::WebviewPanel,
            hermes_profile: None,
        },
        AgentDef {
            id: "kei",
            name: "Kei",
            role: "Hermes · koordinator",
            kind: AgentKind::HermesProfile,
            hermes_profile: Some("default"),
        },
        AgentDef {
            id: "luna",
            name: "Luna",
            role: "Hermes · Discord",
            kind: AgentKind::HermesProfile,
            hermes_profile: Some("luna"),
        },
        AgentDef {
            id: "sta",
            name: "STA",
            role: "Hermes · konten STA",
            kind: AgentKind::HermesProfile,
            hermes_profile: Some("sta"),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roster_v1_exactly_four_agents() {
        let r = registry();
        assert_eq!(r.len(), 4);
        let ids: Vec<&str> = r.iter().map(|a| a.id).collect();
        assert_eq!(ids, ["focalors", "kei", "luna", "sta"]);
    }

    #[test]
    fn oiru_not_in_v1_roster() {
        assert!(registry().iter().all(|a| a.id != "oiru"));
    }

    #[test]
    fn ids_are_unique() {
        let r = registry();
        let mut ids: Vec<&str> = r.iter().map(|a| a.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), r.len());
    }

    #[test]
    fn hermes_agents_have_profiles_and_panel_agent_does_not() {
        for a in registry() {
            match a.kind {
                AgentKind::HermesProfile => assert!(a.hermes_profile.is_some()),
                AgentKind::WebviewPanel => assert!(a.hermes_profile.is_none()),
            }
        }
    }

    #[test]
    fn registry_serializes_for_future_relay_use() {
        let v = serde_json::to_value(registry()).expect("serialize");
        assert_eq!(v[0]["id"], "focalors");
        assert_eq!(v[1]["hermes_profile"], "default");
    }
}
