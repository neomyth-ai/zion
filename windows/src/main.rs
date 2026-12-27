#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Zion 4.2.0 for Windows 10 & Windows 11 — Native Desktop 3D Cinema Camera & Previz Studio
//!
//! Engineered with:
//! - Microsoft Edge WebView2 Direct3D11 hardware WebGL rendering (`tao` + `wry`)
//! - Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) zero-orphan `CREATE_NO_WINDOW`
//!   embedded Node HTTP/SSE/MCP server lifecycle (`0` popup consoles, `0` background leaks)
//! - Windows 11 EcoQoS (`PROCESS_POWER_THROTTLING_EXECUTION_SPEED`) + `K32EmptyWorkingSet`
//!   RAM trimming when unfocused/minimized (`0.0%` idle CPU & minimal battery usage)
//! - Windows 11 Immersive Dark Titlebar (`DWMWA_USE_IMMERSIVE_DARK_MODE`) & Per-Monitor-V2 HiDPI
//! - 1-Click Claude Desktop MCP Agent registration & GitHub Releases updater

mod power;

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tao::dpi::LogicalSize;
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::{Icon as TaoIcon, WindowBuilder};
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{
    Icon as TrayIconImage, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent,
};
use wry::{WebContext, WebViewBuilder};

const ZION_VERSION: &str = "4.2.0";
const TRAY_PNG_BYTES: &[u8] = include_bytes!("../assets/tray_32.png");

#[derive(Debug, Clone)]
enum AppEvent {
    FocusStudioWindow,
    OpenWorkspaceExplorer,
    ConnectClaudeAgent,
    CheckForUpdates,
    SelftestComplete { exit_code: i32 },
    QuitStudio,
}

/// Win32 Job Object guard ensuring the spawned `node.exe server.mjs` child is immediately
/// terminated by the Windows kernel even if `Zion.exe` is force-killed in Task Manager.
struct ServerProcessGuard {
    child: Option<Child>,
    #[cfg(windows)]
    job_handle: isize,
}

impl ServerProcessGuard {
    fn new(child: Option<Child>) -> Self {
        #[cfg(windows)]
        let job_handle = unsafe {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::System::JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            };

            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if !job.is_null() {
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let _ = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if let Some(ref ch) = child {
                    let _ = AssignProcessToJobObject(job, ch.as_raw_handle() as *mut _);
                }
            }
            job as isize
        };

        Self {
            child,
            #[cfg(windows)]
            job_handle,
        }
    }

    fn shutdown(&mut self) {
        if let Some(mut ch) = self.child.take() {
            let _ = ch.kill();
            let _ = ch.wait();
        }
        #[cfg(windows)]
        if self.job_handle != 0 {
            unsafe {
                use windows_sys::Win32::Foundation::CloseHandle;
                let _ = CloseHandle(self.job_handle as *mut _);
            }
            self.job_handle = 0;
        }
    }
}

impl Drop for ServerProcessGuard {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn zion_app_support_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("ZION_APP_SUPPORT_DIR") {
        if !custom.trim().is_empty() {
            let pb = PathBuf::from(custom.trim());
            let _ = fs::create_dir_all(&pb);
            return pb;
        }
    }
    let base = std::env::var("LOCALAPPDATA")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".to_string());
            PathBuf::from(home).join("AppData").join("Local")
        });
    let dir = base.join("Zion");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn resolve_exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn resolve_or_create_api_token(support_dir: &Path) -> String {
    if let Ok(env_tok) = std::env::var("ZION_API_TOKEN") {
        if env_tok.trim().len() >= 16 {
            return env_tok.trim().to_string();
        }
    }
    let token_path = support_dir.join(".api_token");
    if let Ok(existing) = fs::read_to_string(&token_path) {
        let trimmed = existing.trim();
        if trimmed.len() >= 32 {
            return trimmed.to_string();
        }
    }

    let mut bytes = [0u8; 32];
    let _ = getrandom::getrandom(&mut bytes);
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let _ = fs::write(&token_path, format!("{hex}\n"));
    hex
}

fn resolve_node_exe(exe_dir: &Path) -> PathBuf {
    if let Ok(custom) = std::env::var("ZION_NODE_BIN") {
        let pb = PathBuf::from(custom.trim());
        if pb.is_file() {
            return pb;
        }
    }
    let candidates = [
        exe_dir.join("runtime").join("node.exe"),
        exe_dir.join("node.exe"),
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

fn resolve_app_resources_dir(exe_dir: &Path) -> PathBuf {
    let packaged = exe_dir.join("resources");
    if packaged.join("app").join("server.mjs").is_file() {
        return packaged;
    }
    // Walk up 1..4 levels for local `windows\target\*\release\Zion.exe` dev builds
    let mut cur = Some(exe_dir);
    for _ in 0..5 {
        if let Some(d) = cur {
            if d.join("dist-server").join("server.mjs").is_file() {
                return d.to_path_buf();
            }
            cur = d.parent();
        }
    }
    packaged
}

fn resolve_server_mjs(exe_dir: &Path, res_dir: &Path) -> Option<PathBuf> {
    let candidates = [
        res_dir.join("app").join("server.mjs"),
        res_dir.join("dist-server").join("server.mjs"),
        exe_dir.join("resources").join("app").join("server.mjs"),
        exe_dir.join("dist-server").join("server.mjs"),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

fn resolve_encoder_exe(exe_dir: &Path, res_dir: &Path) -> Option<PathBuf> {
    let candidates = [
        exe_dir.join("ZionAVEncoder.exe"),
        res_dir.join("dist-server").join("ZionAVEncoder.exe"),
        res_dir
            .join("windows")
            .join("target")
            .join("x86_64-pc-windows-msvc")
            .join("release")
            .join("ZionAVEncoder.exe"),
        res_dir
            .join("windows")
            .join("target")
            .join("aarch64-pc-windows-msvc")
            .join("release")
            .join("ZionAVEncoder.exe"),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

/// Syncs portable MCP + CLI scripts into `%LOCALAPPDATA%\Zion\` so Claude Desktop / Cursor MCP
/// registrations never break when the app folder moves or updates.
fn sync_portable_agent_tools(support_dir: &Path, res_dir: &Path) {
    let app_dir = if res_dir.join("app").is_dir() {
        res_dir.join("app")
    } else {
        res_dir.to_path_buf()
    };

    let pairs = [
        (
            app_dir.join("mcp").join("zion-mcp-server.mjs"),
            support_dir.join("mcp").join("zion-mcp-server.mjs"),
        ),
        (
            app_dir.join("cli").join("zion.mjs"),
            support_dir.join("cli").join("zion.mjs"),
        ),
        (
            app_dir
                .join("src")
                .join("shared")
                .join("crowdVariance.mjs"),
            support_dir
                .join("src")
                .join("shared")
                .join("crowdVariance.mjs"),
        ),
        (
            app_dir.join("docs").join("AGENT_GUIDE.md"),
            support_dir.join("AGENT_GUIDE.md"),
        ),
    ];

    for (src, dst) in pairs {
        if src.is_file() {
            if let Some(parent) = dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::copy(&src, &dst);
        }
    }

    // Record appResourcesDir inside runtime.json for MCP/CLI standalone resolution
    let rt_path = support_dir.join("runtime.json");
    let mut rt_obj: Value = fs::read_to_string(&rt_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    if let Some(map) = rt_obj.as_object_mut() {
        map.insert(
            "appResourcesDir".to_string(),
            json!(res_dir.to_string_lossy().to_string()),
        );
    }
    let _ = fs::write(
        &rt_path,
        serde_json::to_string_pretty(&rt_obj).unwrap_or_else(|_| "{}".to_string()),
    );
}

fn read_active_port(support_dir: &Path) -> u16 {
    if let Ok(p) = std::env::var("ZION_PORT") {
        if let Ok(n) = p.trim().parse::<u16>() {
            if n > 0 {
                return n;
            }
        }
    }
    let rt_path = support_dir.join("runtime.json");
    if let Ok(raw) = fs::read_to_string(&rt_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            if let Some(p) = v.get("activePort").and_then(|x| x.as_u64()) {
                if (1..=65535).contains(&p) {
                    return p as u16;
                }
            }
        }
    }
    5179
}

fn is_server_healthy(port: u16, token: &str) -> bool {
    let url = format!("http://127.0.0.1:{port}/api/agent/catalog");
    ureq::get(&url)
        .set("X-Zion-Token", token)
        .timeout(Duration::from_millis(800))
        .call()
        .map(|r| r.status() == 200)
        .unwrap_or(false)
}

fn boot_embedded_server_if_needed(
    exe_dir: &Path,
    res_dir: &Path,
    support_dir: &Path,
    token: &str,
) -> Result<(u16, Option<Child>), String> {
    let initial_port = read_active_port(support_dir);
    if is_server_healthy(initial_port, token) {
        return Ok((initial_port, None));
    }

    let server_mjs = resolve_server_mjs(exe_dir, res_dir).ok_or_else(|| {
        format!(
            "Bundled server.mjs not found under {}",
            res_dir.display()
        )
    })?;
    let node_exe = resolve_node_exe(exe_dir);

    let mut cmd = Command::new(&node_exe);
    cmd.arg(&server_mjs)
        .env("ZION_API_TOKEN", token)
        .env("ZION_APP_SUPPORT_DIR", support_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if let Some(enc) = resolve_encoder_exe(exe_dir, res_dir) {
        cmd.env("ZION_AV_ENCODER_BIN", enc);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Failed to start Zion server ({} {}): {e}",
            node_exe.display(),
            server_mjs.display()
        )
    })?;

    let deadline = Instant::now() + Duration::from_secs(12);
    while Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("Zion server exited prematurely with {status}"));
        }
        let port = read_active_port(support_dir);
        if is_server_healthy(port, token) {
            return Ok((port, Some(child)));
        }
        std::thread::sleep(Duration::from_millis(120));
    }

    let _ = child.kill();
    Err("Timed out waiting for local Zion studio server on 127.0.0.1".to_string())
}

fn load_rgba_icon() -> Option<(Vec<u8>, u32, u32)> {
    let img = image::load_from_memory(TRAY_PNG_BYTES).ok()?.into_rgba8();
    let (w, h) = img.dimensions();
    Some((img.into_raw(), w, h))
}

fn show_native_message_box(title: &str, message: &str, is_error: bool) {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            MessageBoxW, MB_ICONERROR, MB_ICONINFORMATION, MB_OK,
        };
        let mut t_wide: Vec<u16> = title.encode_utf16().collect();
        t_wide.push(0);
        let mut m_wide: Vec<u16> = message.encode_utf16().collect();
        m_wide.push(0);
        let flags = MB_OK | if is_error { MB_ICONERROR } else { MB_ICONINFORMATION };
        let _ = MessageBoxW(std::ptr::null_mut(), m_wide.as_ptr(), t_wide.as_ptr(), flags);
    }
    #[cfg(not(windows))]
    {
        eprintln!("[{title}] (error={is_error}): {message}");
    }
}

fn connect_claude_desktop_mcp(exe_dir: &Path, support_dir: &Path) {
    let mcp_script = support_dir.join("mcp").join("zion-mcp-server.mjs");
    if !mcp_script.is_file() {
        show_native_message_box(
            "Zion AI Agent Setup",
            "Could not find synced zion-mcp-server.mjs in %LOCALAPPDATA%\\Zion\\mcp.",
            true,
        );
        return;
    }
    let node_exe = resolve_node_exe(exe_dir);
    let appdata = std::env::var("APPDATA").unwrap_or_else(|_| {
        let home = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".to_string());
        format!(r"{home}\AppData\Roaming")
    });
    let claude_dir = PathBuf::from(appdata).join("Claude");
    let _ = fs::create_dir_all(&claude_dir);
    let cfg_path = claude_dir.join("claude_desktop_config.json");

    let mut cfg: Value = fs::read_to_string(&cfg_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    if !cfg.is_object() {
        cfg = json!({});
    }
    let obj = cfg.as_object_mut().unwrap();
    if !obj.get("mcpServers").map(|v| v.is_object()).unwrap_or(false) {
        obj.insert("mcpServers".to_string(), json!({}));
    }
    if let Some(servers) = obj.get_mut("mcpServers").and_then(|v| v.as_object_mut()) {
        servers.insert(
            "zion".to_string(),
            json!({
                "command": node_exe.to_string_lossy().to_string(),
                "args": [mcp_script.to_string_lossy().to_string()]
            }),
        );
    }

    match fs::write(
        &cfg_path,
        format!(
            "{}\n",
            serde_json::to_string_pretty(&cfg).unwrap_or_else(|_| "{}".to_string())
        ),
    ) {
        Ok(()) => show_native_message_box(
            "Zion AI Co-Director Connected",
            &format!(
                "Registered Zion 4.2.0 MCP server (11 tools + Sculta-Pipe) into Claude Desktop:\n\n{}\n\nRestart Claude Desktop to start directing 3D shots!",
                cfg_path.display()
            ),
            false,
        ),
        Err(e) => show_native_message_box(
            "Zion AI Agent Setup Error",
            &format!("Failed writing {}: {e}", cfg_path.display()),
            true,
        ),
    }
}

fn open_workspace_in_explorer(port: u16, token: &str) {
    let url = format!("http://127.0.0.1:{port}/api/settings/reveal-root");
    let _ = ureq::post(&url)
        .set("X-Zion-Token", token)
        .timeout(Duration::from_secs(3))
        .send_string("{}");
}

fn check_github_updates_async() {
    std::thread::spawn(|| {
        let resp = ureq::get("https://api.github.com/repos/neomyth-ai/zion/releases/latest")
            .set("User-Agent", "ZionWindowsApp/4.2")
            .timeout(Duration::from_secs(6))
            .call();
        match resp {
            Ok(r) => {
                if let Ok(v) = r.into_json::<Value>() {
                    let tag = v
                        .get("tag_name")
                        .and_then(|x| x.as_str())
                        .unwrap_or("v4.2.0");
                    let clean_latest = tag.trim_start_matches('v');
                    if clean_latest != ZION_VERSION && clean_latest > ZION_VERSION {
                        let html_url = v
                            .get("html_url")
                            .and_then(|x| x.as_str())
                            .unwrap_or("https://github.com/neomyth-ai/zion/releases/latest");
                        show_native_message_box(
                            "Zion Update Available",
                            &format!(
                                "A newer version of Zion ({tag}) is available on GitHub!\nOpening {html_url} in your browser."
                            ),
                            false,
                        );
                        let _ = Command::new("explorer.exe").arg(html_url).spawn();
                    } else {
                        show_native_message_box(
                            "Zion is Up to Date",
                            &format!("You are running the latest version of Zion (v{ZION_VERSION})."),
                            false,
                        );
                    }
                }
            }
            Err(e) => show_native_message_box(
                "Zion Update Check",
                &format!("Could not reach GitHub Releases: {e}"),
                true,
            ),
        }
    });
}

/// Automated end-to-end Windows WebView2 + Direct3D11 WebGL + Media Foundation H.264 GUI self-test (`--selftest`).
fn spawn_selftest_runner(
    port: u16,
    token: String,
    proxy: EventLoopProxy<AppEvent>,
) {
    std::thread::Builder::new()
        .name("zion-win-selftest".into())
        .spawn(move || {
            let mut log_lines: Vec<String> = Vec::new();
            let mut failed = false;

            let mut record = |ok: bool, name: &str, detail: String| {
                let prefix = if ok { "PASS" } else { "FAIL" };
                let line = format!("{prefix} [{name}] {detail}");
                println!("{line}");
                log_lines.push(line);
                if !ok {
                    failed = true;
                }
            };

            let base = format!("http://127.0.0.1:{port}");

            // 1. Wait up to 35s for live Microsoft Edge WebView2 to connect over SSE & initialize Three.js WebGL
            let mut browser_connected = false;
            let deadline = Instant::now() + Duration::from_secs(35);
            while Instant::now() < deadline {
                if let Ok(resp) = ureq::get(&format!("{base}/api/agent/state"))
                    .set("X-Zion-Token", &token)
                    .timeout(Duration::from_secs(3))
                    .call()
                {
                    if let Ok(v) = resp.into_json::<Value>() {
                        let browsers = v
                            .get("connectedBrowsers")
                            .and_then(|x| x.as_u64())
                            .unwrap_or(0);
                        if browsers >= 1 {
                            browser_connected = true;
                            break;
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(250));
            }
            record(
                browser_connected,
                "webview2_sse_bridge",
                format!("Live Edge WebView2 connected to 127.0.0.1:{port}"),
            );

            if browser_connected {
                // 2a. Create a studio production & activate it in WebView2 so ProjectHubScreen transitions into live 3D ZionViewport
                let create_body = json!({
                    "name": "Windows Studio Selftest",
                    "description": "WebView2 Direct3D11 + Media Foundation QA",
                    "template": "film",
                    "aspectRatio": "16:9"
                });
                let mut created_proj_id = String::new();
                match ureq::post(&format!("{base}/api/projects/create"))
                    .set("X-Zion-Token", &token)
                    .timeout(Duration::from_secs(10))
                    .send_json(create_body)
                {
                    Ok(r) => {
                        let v: Value = r.into_json().unwrap_or_else(|_| json!({}));
                        created_proj_id = v
                            .get("project")
                            .and_then(|p| p.get("id"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_string();
                        record(
                            !created_proj_id.is_empty(),
                            "production_hub_create",
                            format!("Created project '{created_proj_id}'"),
                        );
                    }
                    Err(e) => record(false, "production_hub_create", format!("Create project failed: {e}")),
                }

                if !created_proj_id.is_empty() {
                    let open_op = json!({
                        "type": "set_active_project",
                        "projectId": created_proj_id,
                        "folderRelPath": "02_Scenes/Scene 01"
                    });
                    let _ = ureq::post(&format!("{base}/api/agent/op"))
                        .set("X-Zion-Token", &token)
                        .timeout(Duration::from_secs(15))
                        .send_json(open_op);
                    // Allow Three.js WebGL 2.0 Direct3D11 canvas inside ZionViewport to mount cleanly
                    std::thread::sleep(Duration::from_millis(800));
                }

                // 2b. Load 3D Courtyard preset + apply cinema shot inside WebView2 Three.js
                let op_body = json!({
                    "ops": [
                        { "type": "load_preset", "presetId": "courtyard", "aspectRatio": "16:9" },
                        { "type": "apply_shot", "shotId": "push_in", "rigMode": "gimbal", "autoPlay": false }
                    ]
                });
                match ureq::post(&format!("{base}/api/agent/op"))
                    .set("X-Zion-Token", &token)
                    .timeout(Duration::from_secs(15))
                    .send_json(op_body)
                {
                    Ok(r) => record(r.status() == 200, "webgl_stage_choreograph", "Loaded 3D courtyard + push_in shot".into()),
                    Err(e) => record(false, "webgl_stage_choreograph", format!("Op failed: {e}")),
                }

                // 3. Render real 3D WebGL snapshot frame from WebView2 Direct3D11
                let out_dir = std::env::temp_dir().join(format!("zion-win-selftest-{}", std::process::id()));
                let _ = fs::create_dir_all(&out_dir);

                let snap_req = json!({
                    "timeSec": 0.4,
                    "pass": "clay",
                    "shotName": "win_selftest_snap",
                    "outputDir": out_dir.to_string_lossy().to_string(),
                    "returnInlineImage": false
                });
                match ureq::post(&format!("{base}/api/agent/snapshot"))
                    .set("X-Zion-Token", &token)
                    .timeout(Duration::from_secs(30))
                    .send_json(snap_req)
                {
                    Ok(r) => {
                        let v: Value = r.into_json().unwrap_or_else(|_| json!({}));
                        let fp = v
                            .get("imagePath")
                            .or_else(|| v.get("filePath"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("");
                        let sz = fs::metadata(fp).map(|m| m.len()).unwrap_or(0);
                        record(sz > 2048, "webgl_d3d11_snapshot", format!("file={fp} ({sz} bytes)"));
                    }
                    Err(e) => record(false, "webgl_d3d11_snapshot", format!("Snapshot failed: {e}")),
                }

                // 4. Render real H.264 MP4 via WebView2 Three.js -> ZionAVEncoder.exe (Microsoft Media Foundation)
                let mp4_req = json!({
                    "shotName": "win_selftest_depth",
                    "pass": "depth",
                    "fps": 24,
                    "resolution": "720p",
                    "outputDir": out_dir.to_string_lossy().to_string()
                });
                match ureq::post(&format!("{base}/api/agent/render-mp4"))
                    .set("X-Zion-Token", &token)
                    .timeout(Duration::from_secs(90))
                    .send_json(mp4_req)
                {
                    Ok(r) => {
                        let v: Value = r.into_json().unwrap_or_else(|_| json!({}));
                        let mp4_p = v
                            .get("mp4Path")
                            .or_else(|| v.get("filePath"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("");
                        let bytes = fs::read(mp4_p).unwrap_or_default();
                        let has_ftyp = bytes.len() > 12 && &bytes[4..8] == b"ftyp";
                        record(
                            has_ftyp && bytes.len() > 2048,
                            "media_foundation_h264_mp4",
                            format!("mp4={mp4_p} ({} bytes, ftyp={has_ftyp})", bytes.len()),
                        );
                    }
                    Err(e) => record(false, "media_foundation_h264_mp4", format!("Render MP4 failed: {e}")),
                }

                let _ = fs::remove_dir_all(&out_dir);
            }

            // 5. Verify Windows 11 EcoQoS background power throttling + low RAM & idle CPU
            let _ = power::set_process_ecoqos(true);
            power::trim_working_set_gentle();
            let eco_active = power::is_process_ecoqos_active();
            let idle_cpu = power::sample_self_idle_cpu_percent(Duration::from_millis(750));
            let ram_mb = (power::current_process_working_set_bytes() as f64) / (1024.0 * 1024.0);
            let _ = power::set_process_ecoqos(false);
            record(
                eco_active && idle_cpu < 5.0,
                "ecoqos_zero_idle_drain",
                format!("ecoqos={eco_active}, idleCpu={idle_cpu:.2}%, workingSet={ram_mb:.1} MB"),
            );

            if !failed {
                log_lines.push("ALL_ZION_WINDOWS_TESTS_PASSED".to_string());
                println!("ALL_ZION_WINDOWS_TESTS_PASSED");
            }

            if let Ok(log_path) = std::env::var("ZION_SELFTEST_LOG") {
                if !log_path.trim().is_empty() {
                    let _ = fs::write(log_path.trim(), format!("{}\n", log_lines.join("\n")));
                }
            }

            let _ = proxy.send_event(AppEvent::SelftestComplete {
                exit_code: if failed { 1 } else { 0 },
            });
        })
        .ok();
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let is_selftest = args.iter().any(|a| a == "--selftest");

    if is_selftest || args.iter().any(|a| a == "--version" || a == "-v" || a == "--help" || a == "-h")
    {
        power::attach_parent_console_if_needed();
    }

    if args.iter().any(|a| a == "--version" || a == "-v") {
        println!("{ZION_VERSION}");
        return;
    }
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("Zion {ZION_VERSION} for Windows 10/11 — 3D Cinema Camera & Previz Studio");
        println!("Options:");
        println!("  --version     Print Zion version");
        println!("  --selftest    Run automated WebView2 Direct3D11 + Media Foundation H.264 self-test");
        return;
    }

    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::UI::HiDpi::{
            SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        };
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }

    let exe_dir = resolve_exe_dir();
    let support_dir = zion_app_support_dir();
    let res_dir = resolve_app_resources_dir(&exe_dir);
    sync_portable_agent_tools(&support_dir, &res_dir);
    let token = resolve_or_create_api_token(&support_dir);

    let (active_port, spawned_child) =
        match boot_embedded_server_if_needed(&exe_dir, &res_dir, &support_dir, &token) {
            Ok(pair) => pair,
            Err(err) => {
                if is_selftest {
                    eprintln!("FAIL [server_boot] {err}");
                    std::process::exit(1);
                }
                show_native_message_box("Zion Startup Error", &err, true);
                std::process::exit(1);
            }
        };

    let mut server_guard = ServerProcessGuard::new(spawned_child);

    let event_loop = EventLoopBuilder::<AppEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let window_icon = load_rgba_icon().and_then(|(rgba, w, h)| TaoIcon::from_rgba(rgba, w, h).ok());

    let window = WindowBuilder::new()
        .with_title("ZION — 3D Cinema Camera & Previz Lab")
        .with_inner_size(LogicalSize::new(1460.0, 910.0))
        .with_min_inner_size(LogicalSize::new(1080.0, 700.0))
        .with_window_icon(window_icon)
        .build(&event_loop)
        .expect("Failed creating Zion Studio window");

    #[cfg(windows)]
    {
        use tao::platform::windows::WindowExtWindows;
        power::apply_dark_titlebar(window.hwnd() as isize);
    }

    // Build System Tray Icon & Quick Studio Menu
    let tray_menu = Menu::new();
    let item_show = MenuItem::new("Show Zion Studio", true, None);
    let item_explorer = MenuItem::new("Open Workspace Folder in Explorer", true, None);
    let item_claude = MenuItem::new("Connect AI Agent (Claude Desktop MCP)…", true, None);
    let item_updates = MenuItem::new("Check for Updates…", true, None);
    let item_quit = MenuItem::new("Quit Zion", true, None);
    let _ = tray_menu.append(&item_show);
    let _ = tray_menu.append(&item_explorer);
    let _ = tray_menu.append(&item_claude);
    let _ = tray_menu.append(&PredefinedMenuItem::separator());
    let _ = tray_menu.append(&item_updates);
    let _ = tray_menu.append(&PredefinedMenuItem::separator());
    let _ = tray_menu.append(&item_quit);

    let show_id = item_show.id().clone();
    let explorer_id = item_explorer.id().clone();
    let claude_id = item_claude.id().clone();
    let updates_id = item_updates.id().clone();
    let quit_id = item_quit.id().clone();

    let _tray_icon = load_rgba_icon()
        .and_then(|(rgba, w, h)| TrayIconImage::from_rgba(rgba, w, h).ok())
        .and_then(|icon| {
            TrayIconBuilder::new()
                .with_tooltip("Zion 4.2.0 — 3D Cinema Camera & Previz Studio")
                .with_icon(icon)
                .with_menu(Box::new(tray_menu))
                .build()
                .ok()
        });

    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
        if event.id == show_id {
            let _ = menu_proxy.send_event(AppEvent::FocusStudioWindow);
        } else if event.id == explorer_id {
            let _ = menu_proxy.send_event(AppEvent::OpenWorkspaceExplorer);
        } else if event.id == claude_id {
            let _ = menu_proxy.send_event(AppEvent::ConnectClaudeAgent);
        } else if event.id == updates_id {
            let _ = menu_proxy.send_event(AppEvent::CheckForUpdates);
        } else if event.id == quit_id {
            let _ = menu_proxy.send_event(AppEvent::QuitStudio);
        }
    }));

    let tray_proxy = proxy.clone();
    TrayIconEvent::set_event_handler(Some(move |event: TrayIconEvent| {
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
        {
            let _ = tray_proxy.send_event(AppEvent::FocusStudioWindow);
        }
    }));

    // Dedicated WebView2 data directory inside `%LOCALAPPDATA%\Zion\WebView2Data`
    let webview_data_dir = support_dir.join("WebView2Data");
    let _ = fs::create_dir_all(&webview_data_dir);
    let mut web_context = WebContext::new(Some(webview_data_dir));

    let studio_url = format!("http://127.0.0.1:{active_port}/?token={token}");
    let init_js = format!(
        "window.__ZION_PLATFORM__ = 'windows'; window.__ZION_API_TOKEN__ = '{}';",
        token.replace('\'', "")
    );

    let builder = WebViewBuilder::with_web_context(&mut web_context)
        .with_url(&studio_url)
        .with_initialization_script(&init_js)
        .with_background_color((11, 14, 22, 255))
        .with_user_agent(&format!("ZionWindowsApp/{ZION_VERSION}"));

    #[cfg(windows)]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        builder.with_additional_browser_args(
            "--enable-gpu-rasterization --enable-zero-copy --ignore-gpu-blocklist --enable-webgl --enable-unsafe-swiftshader --autoplay-policy=no-user-gesture-required",
        )
    };

    let _webview = builder
        .build(&window)
        .expect("Failed initializing Microsoft Edge WebView2");

    if is_selftest {
        spawn_selftest_runner(active_port, token.clone(), proxy.clone());
    }

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::NewEvents(StartCause::Init) => {
                let _ = power::set_process_ecoqos(false);
            }
            Event::WindowEvent { event, .. } => match event {
                WindowEvent::Focused(focused) => {
                    if focused {
                        let _ = power::set_process_ecoqos(false);
                    } else if !is_selftest {
                        // Engage Windows 11 EcoQoS Efficiency Mode + trim unused RAM pages when Zion is in the background
                        let _ = power::set_process_ecoqos(true);
                        power::trim_working_set_gentle();
                    }
                }
                WindowEvent::CloseRequested => {
                    server_guard.shutdown();
                    *control_flow = ControlFlow::Exit;
                }
                _ => {}
            },
            Event::UserEvent(app_ev) => match app_ev {
                AppEvent::FocusStudioWindow => {
                    window.set_minimized(false);
                    window.set_visible(true);
                    window.set_focus();
                    let _ = power::set_process_ecoqos(false);
                }
                AppEvent::OpenWorkspaceExplorer => {
                    open_workspace_in_explorer(active_port, &token);
                }
                AppEvent::ConnectClaudeAgent => {
                    connect_claude_desktop_mcp(&exe_dir, &support_dir);
                }
                AppEvent::CheckForUpdates => {
                    check_github_updates_async();
                }
                AppEvent::SelftestComplete { exit_code } => {
                    server_guard.shutdown();
                    std::process::exit(exit_code);
                }
                AppEvent::QuitStudio => {
                    server_guard.shutdown();
                    *control_flow = ControlFlow::Exit;
                }
            },
            Event::LoopDestroyed => {
                server_guard.shutdown();
            }
            _ => {}
        }
    });
}
