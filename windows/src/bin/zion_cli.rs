//! `zion.exe` — Native Windows CLI & `--mcp` Stdio Forwarder for Zion 4.2.0
//!
//! Resolves the bundled portable Node.js runtime (`<InstallDir>\runtime\node.exe`) or system
//! `node.exe` and forwards arguments transparently to `cli\zion.mjs` or `mcp\zion-mcp-server.mjs`.
//!
//! For `--mcp`, bridges `zion.exe`'s own Win32 `STD_INPUT_HANDLE` / `STD_OUTPUT_HANDLE` (supporting
//! both synchronous PowerShell/CMD pipes and `FILE_FLAG_OVERLAPPED` Node/Electron pipes) to
//! `zion-mcp-server.mjs` over an authenticated ephemeral `127.0.0.1` loopback TCP socket, completely
//! bypassing Windows `CreateProcessW` `fd 0` `libuv` pipe-inheritance bugs (`nodejs/node#35997`).

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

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
    if cfg!(windows) {
        PathBuf::from("node.exe")
    } else {
        PathBuf::from("node")
    }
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
mod win_stdio_io {
    use windows_sys::Win32::Foundation::{
        GetLastError, ERROR_BROKEN_PIPE, ERROR_HANDLE_EOF, ERROR_INVALID_PARAMETER,
        ERROR_IO_PENDING, ERROR_NO_DATA, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Threading::ResetEvent;

    pub fn read_parent_stdin(
        buf: &mut [u8],
        event_handle: *mut core::ffi::c_void,
    ) -> Result<usize, u32> {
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

    pub fn write_parent_stdout_all(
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
}

fn run_mcp_over_loopback_tcp(mut cmd: Command, node_bin: &Path) -> ! {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap_or_else(|e| {
        eprintln!("zion --mcp error: Failed binding ephemeral loopback port: {e}");
        std::process::exit(1);
    });
    let port = listener.local_addr().unwrap().port();

    let mut secret_bytes = [0u8; 16];
    let _ = getrandom::getrandom(&mut secret_bytes);
    let secret: String = secret_bytes.iter().map(|b| format!("{b:02x}")).collect();

    cmd.env("ZION_MCP_STDIO_TCP_PORT", port.to_string())
        .env("ZION_MCP_STDIO_TCP_TOKEN", &secret)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().unwrap_or_else(|e| {
        eprintln!(
            "zion --mcp error: Failed launching Node MCP runtime ({}): {e}",
            node_bin.display()
        );
        std::process::exit(1);
    });

    let _ = listener.set_nonblocking(false);
    let (stream, _) = match listener.accept() {
        Ok(pair) => pair,
        Err(e) => {
            eprintln!("zion --mcp error: Loopback handshake failed: {e}");
            let _ = child.kill();
            std::process::exit(1);
        }
    };
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));

    let mut reader = BufReader::new(stream.try_clone().expect("clone tcp stream"));
    let mut hello_line = String::new();
    if reader.read_line(&mut hello_line).is_err()
        || hello_line.trim() != format!("ZION_HELLO {secret}")
    {
        eprintln!("zion --mcp error: Invalid loopback handshake from Node MCP worker");
        let _ = child.kill();
        std::process::exit(1);
    }
    let _ = reader.get_ref().set_read_timeout(None);

    let mut write_sock = stream;

    // Pump parent stdin -> TCP socket -> node.exe
    std::thread::Builder::new()
        .name("zion-mcp-in".into())
        .spawn(move || {
            #[cfg(windows)]
            unsafe {
                use windows_sys::Win32::Foundation::CloseHandle;
                use windows_sys::Win32::System::Threading::CreateEventW;
                let ev = CreateEventW(std::ptr::null(), 1, 0, std::ptr::null());
                let mut buf = [0u8; 16 * 1024];
                while let Ok(n) = win_stdio_io::read_parent_stdin(&mut buf, ev) {
                    if n == 0 {
                        break;
                    }
                    if write_sock.write_all(&buf[..n]).is_err() || write_sock.flush().is_err() {
                        break;
                    }
                }
                if !ev.is_null() {
                    let _ = CloseHandle(ev);
                }
            }
            #[cfg(not(windows))]
            {
                let mut stdin = std::io::stdin();
                let mut buf = [0u8; 16 * 1024];
                while let Ok(n) = stdin.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    if write_sock.write_all(&buf[..n]).is_err() || write_sock.flush().is_err() {
                        break;
                    }
                }
            }
            let _ = write_sock.write_all(b"\n{\"jsonrpc\":\"2.0\",\"method\":\"__zion_eof__\"}\n");
            let _ = write_sock.flush();
            let _ = write_sock.shutdown(Shutdown::Write);
        })
        .ok();

    // Pump node.exe TCP socket -> parent stdout
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::CreateEventW;
        let ev = CreateEventW(std::ptr::null(), 1, 0, std::ptr::null());
        let mut buf = [0u8; 32 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if win_stdio_io::write_parent_stdout_all(&buf[..n], ev).is_err() {
                        break;
                    }
                }
            }
        }
        if !ev.is_null() {
            let _ = CloseHandle(ev);
        }
    }
    #[cfg(not(windows))]
    {
        let mut stdout = std::io::stdout();
        let _ = std::io::copy(&mut reader, &mut stdout);
        let _ = stdout.flush();
    }

    let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(0);
    std::process::exit(code);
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
        run_mcp_over_loopback_tcp(cmd, &node_bin);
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
