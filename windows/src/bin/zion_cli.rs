//! `zion.exe` — Native Windows CLI & `--mcp` Stdio Forwarder for Zion 4.2.0
//!
//! Resolves the bundled portable Node.js runtime (`<InstallDir>\runtime\node.exe`) or system
//! `node.exe` and forwards arguments + stdio transparently to `cli\zion.mjs` or `mcp\zion-mcp-server.mjs`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn resolve_exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn resolve_install_root(exe_dir: &Path) -> PathBuf {
    // Handles `<InstallDir>\zion.exe`, `<InstallDir>\bin\zion.exe`, and `windows\target\*\release\zion.exe`
    if exe_dir
        .file_name()
        .map(|n| n.to_string_lossy().eq_ignore_ascii_case("bin"))
        .unwrap_or(false)
    {
        if let Some(parent) = exe_dir.parent() {
            return parent.to_path_buf();
        }
    }
    exe_dir.to_path_buf()
}

fn resolve_node_exe(install_root: &Path) -> PathBuf {
    if let Ok(custom) = std::env::var("ZION_NODE_BIN") {
        let pb = PathBuf::from(custom.trim());
        if pb.is_file() {
            return pb;
        }
    }

    let candidates = [
        install_root.join("runtime").join("node.exe"),
        install_root.join("node.exe"),
        PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
        PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"),
    ];
    for c in candidates {
        if c.is_file() {
            return c;
        }
    }
    PathBuf::from("node.exe")
}

fn resolve_script_path(install_root: &Path, is_mcp: bool) -> Result<PathBuf, String> {
    let rel_target = if is_mcp {
        Path::new("mcp").join("zion-mcp-server.mjs")
    } else {
        Path::new("cli").join("zion.mjs")
    };

    let mut candidates = vec![
        install_root
            .join("resources")
            .join("app")
            .join(&rel_target),
        install_root.join(&rel_target),
    ];

    // Also walk up 1..4 levels for local `windows\target\*\release\zion.exe` dev builds
    let mut cur = Some(install_root);
    for _ in 0..5 {
        if let Some(d) = cur {
            candidates.push(d.join(&rel_target));
            cur = d.parent();
        }
    }

    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local_app).join("Zion").join(&rel_target));
    }

    for c in candidates {
        if c.is_file() {
            return Ok(c);
        }
    }

    Err(format!(
        "Could not locate Zion script '{}' relative to {}",
        rel_target.display(),
        install_root.display()
    ))
}

fn main() {
    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    let is_mcp = raw_args
        .first()
        .map(|a| a == "--mcp" || a == "mcp")
        .unwrap_or(false);

    let exe_dir = resolve_exe_dir();
    let install_root = resolve_install_root(&exe_dir);
    let node_bin = resolve_node_exe(&install_root);
    let script_path = match resolve_script_path(&install_root, is_mcp) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("zion error: {e}");
            std::process::exit(1);
        }
    };

    let mut cmd = Command::new(&node_bin);
    cmd.arg(&script_path);
    if is_mcp {
        cmd.args(raw_args.iter().skip(1));
    } else {
        cmd.args(&raw_args);
    }

    let enc_cand = install_root.join("ZionAVEncoder.exe");
    if enc_cand.is_file() && std::env::var("ZION_AV_ENCODER_BIN").is_err() {
        cmd.env("ZION_AV_ENCODER_BIN", &enc_cand);
    }

    cmd.stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    match cmd.status() {
        Ok(st) => std::process::exit(st.code().unwrap_or(1)),
        Err(err) => {
            eprintln!(
                "zion error: Failed launching Node runtime ({}): {err}",
                node_bin.display()
            );
            std::process::exit(1);
        }
    }
}
