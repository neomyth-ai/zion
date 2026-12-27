//! `zion.exe` — Native Windows CLI & `--mcp` Stdio Forwarder for Zion 4.2.0
//!
//! Resolves the bundled portable Node.js runtime (`<InstallDir>\runtime\node.exe`) or system
//! `node.exe` and forwards arguments + stdio transparently to `cli\zion.mjs` or `mcp\zion-mcp-server.mjs`.
//!
//! Includes a universal Win32 synchronous + `FILE_FLAG_OVERLAPPED` stdio pipe relay for `--mcp`
//! so `zion.exe --mcp` works seamlessly whether spawned by Claude Desktop / Cursor / Node (`libuv`
//! overlapped named pipes) or PowerShell / CMD (synchronous anonymous pipes).

#[cfg(not(windows))]
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn resolve_exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn resolve_install_root(exe_dir: &Path) -> PathBuf {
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

#[cfg(windows)]
mod win_stdio_relay {
    use std::io::{Read, Write};
    use std::process::{ChildStdin, ChildStdout};
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_BROKEN_PIPE, ERROR_HANDLE_EOF, ERROR_INVALID_PARAMETER,
        ERROR_IO_PENDING, ERROR_NO_DATA, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Threading::{CreateEventW, ResetEvent};

    /// Reads from `STD_INPUT_HANDLE` transparently supporting both synchronous pipes/consoles
    /// AND `FILE_FLAG_OVERLAPPED` named pipes created by Node.js / Electron MCP hosts.
    fn read_parent_stdin(buf: &mut [u8], event_handle: *mut core::ffi::c_void) -> Result<usize, u32> {
        unsafe {
            let h = GetStdHandle(STD_INPUT_HANDLE);
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                return Ok(0);
            }
            let mut n_read: u32 = 0;
            let ok = ReadFile(
                h,
                buf.as_mut_ptr(),
                buf.len() as u32,
                &mut n_read,
                std::ptr::null_mut(),
            );
            if ok != 0 {
                return Ok(n_read as usize);
            }
            let err = GetLastError();
            if err == ERROR_BROKEN_PIPE || err == ERROR_HANDLE_EOF || err == ERROR_NO_DATA {
                return Ok(0);
            }
            if err != ERROR_INVALID_PARAMETER {
                return Err(err);
            }

            // Handle was opened with FILE_FLAG_OVERLAPPED (e.g. spawned by Node/Electron libuv)
            let _ = ResetEvent(event_handle);
            let mut ov: OVERLAPPED = std::mem::zeroed();
            ov.hEvent = event_handle;
            let mut ov_read: u32 = 0;
            let ok2 = ReadFile(
                h,
                buf.as_mut_ptr(),
                buf.len() as u32,
                &mut ov_read,
                &mut ov,
            );
            if ok2 != 0 {
                return Ok(ov_read as usize);
            }
            let err2 = GetLastError();
            if err2 == ERROR_IO_PENDING {
                let mut transferred: u32 = 0;
                if GetOverlappedResult(h, &ov, &mut transferred, 1) != 0 {
                    return Ok(transferred as usize);
                }
                let err3 = GetLastError();
                if err3 == ERROR_BROKEN_PIPE || err3 == ERROR_HANDLE_EOF || err3 == ERROR_NO_DATA {
                    return Ok(0);
                }
                return Err(err3);
            }
            if err2 == ERROR_BROKEN_PIPE || err2 == ERROR_HANDLE_EOF || err2 == ERROR_NO_DATA {
                return Ok(0);
            }
            Err(err2)
        }
    }

    /// Writes all bytes to `STD_OUTPUT_HANDLE` supporting both synchronous and `FILE_FLAG_OVERLAPPED` handles.
    fn write_parent_stdout_all(
        mut data: &[u8],
        event_handle: *mut core::ffi::c_void,
    ) -> Result<(), u32> {
        unsafe {
            let h = GetStdHandle(STD_OUTPUT_HANDLE);
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                return Ok(());
            }
            while !data.is_empty() {
                let mut n_written: u32 = 0;
                let ok = WriteFile(
                    h,
                    data.as_ptr(),
                    data.len() as u32,
                    &mut n_written,
                    std::ptr::null_mut(),
                );
                if ok != 0 {
                    data = &data[n_written as usize..];
                    continue;
                }
                let err = GetLastError();
                if err != ERROR_INVALID_PARAMETER {
                    return Err(err);
                }

                let _ = ResetEvent(event_handle);
                let mut ov: OVERLAPPED = std::mem::zeroed();
                ov.hEvent = event_handle;
                let mut ov_written: u32 = 0;
                let ok2 = WriteFile(
                    h,
                    data.as_ptr(),
                    data.len() as u32,
                    &mut ov_written,
                    &mut ov,
                );
                if ok2 != 0 {
                    data = &data[ov_written as usize..];
                    continue;
                }
                let err2 = GetLastError();
                if err2 == ERROR_IO_PENDING {
                    let mut transferred: u32 = 0;
                    if GetOverlappedResult(h, &ov, &mut transferred, 1) != 0 {
                        data = &data[transferred as usize..];
                        continue;
                    }
                    return Err(GetLastError());
                }
                return Err(err2);
            }
            Ok(())
        }
    }

    pub fn pump_mcp_stdio(mut child_stdin: ChildStdin, mut child_stdout: ChildStdout) {
        std::thread::Builder::new()
            .name("zion-mcp-stdin".into())
            .spawn(move || unsafe {
                let ev = CreateEventW(std::ptr::null(), 1, 0, std::ptr::null());
                let mut buf = [0u8; 16 * 1024];
                while let Ok(n) = read_parent_stdin(&mut buf, ev) {
                    if n == 0 {
                        break;
                    }
                    if child_stdin.write_all(&buf[..n]).is_err() || child_stdin.flush().is_err() {
                        break;
                    }
                }
                // Explicitly notify node.exe of stdin EOF in-band so Windows anonymous pipes (nodejs/node#35997) exit cleanly after draining queued RPCs
                let _ = child_stdin.write_all(b"\n{\"jsonrpc\":\"2.0\",\"method\":\"__zion_eof__\"}\n");
                let _ = child_stdin.flush();
                drop(child_stdin);
                if !ev.is_null() {
                    let _ = CloseHandle(ev);
                }
            })
            .ok();

        let out_join = std::thread::Builder::new()
            .name("zion-mcp-stdout".into())
            .spawn(move || unsafe {
                let ev = CreateEventW(std::ptr::null(), 1, 0, std::ptr::null());
                let mut buf = [0u8; 32 * 1024];
                while let Ok(n) = child_stdout.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    if write_parent_stdout_all(&buf[..n], ev).is_err() {
                        break;
                    }
                }
                if !ev.is_null() {
                    let _ = CloseHandle(ev);
                }
            })
            .ok();

        if let Some(h) = out_join {
            let _ = h.join();
        }
    }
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

    if is_mcp {
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(err) => {
                eprintln!(
                    "zion error: Failed launching Node MCP runtime ({}): {err}",
                    node_bin.display()
                );
                std::process::exit(1);
            }
        };

        let child_stdin = child.stdin.take().expect("piped child stdin");
        let child_stdout = child.stdout.take().expect("piped child stdout");

        #[cfg(windows)]
        win_stdio_relay::pump_mcp_stdio(child_stdin, child_stdout);

        #[cfg(not(windows))]
        {
            let mut cin = child_stdin;
            let mut cout = child_stdout;
            std::thread::spawn(move || {
                let mut stdin = std::io::stdin();
                let mut buf = [0u8; 8192];
                while let Ok(n) = stdin.read(&mut buf) {
                    if n == 0 || cin.write_all(&buf[..n]).is_err() {
                        break;
                    }
                }
            });
            let _ = std::io::copy(&mut cout, &mut std::io::stdout());
        }

        let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(0);
        std::process::exit(code);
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
