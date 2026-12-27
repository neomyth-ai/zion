//! `zion.exe` — Native Windows CLI & `--mcp` Stdio Forwarder for Zion 4.2.0
//!
//! Resolves the bundled portable Node.js runtime (`<InstallDir>\runtime\node.exe`) or system
//! `node.exe` and forwards arguments transparently to `cli\zion.mjs` or `mcp\zion-mcp-server.mjs`.
//!
//! For `--mcp`, `zion.exe` reads `std::io::stdin()` and writes `std::io::stdout()` directly in Rust
//! and talks to `zion-mcp-server.mjs` over an authenticated `127.0.0.1` loopback TCP socket so
//! Windows `CreateProcessW` -> `libuv` `fd 0` pipe inheritance quirks never occur.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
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

    let mut child = cmd.spawn().unwrap_or_else(|e| {
        eprintln!(
            "zion --mcp error: Failed launching Node MCP runtime ({}): {e}",
            node_bin.display()
        );
        std::process::exit(1);
    });

    let _ = listener.set_nonblocking(true);
    let accept_deadline = std::time::Instant::now() + Duration::from_secs(10);
    let stream = loop {
        match listener.accept() {
            Ok((s, _)) => break s,
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if let Ok(Some(status)) = child.try_wait() {
                    eprintln!("zion --mcp error: Node MCP worker exited before handshake ({status})");
                    std::process::exit(1);
                }
                if std::time::Instant::now() >= accept_deadline {
                    eprintln!("zion --mcp error: Timed out waiting for Node MCP loopback handshake");
                    let _ = child.kill();
                    std::process::exit(1);
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                eprintln!("zion --mcp error: Loopback accept failed: {e}");
                let _ = child.kill();
                std::process::exit(1);
            }
        }
    };
    let _ = stream.set_nonblocking(false);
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

    // Pump parent stdin -> TCP socket -> node.exe (do NOT half-close socket; send in-band __zion_eof__ so Node drains all responses first)
    std::thread::Builder::new()
        .name("zion-mcp-in".into())
        .spawn(move || {
            let mut stdin = std::io::stdin();
            let mut buf = [0u8; 16 * 1024];
            loop {
                match stdin.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if write_sock.write_all(&buf[..n]).is_err() || write_sock.flush().is_err() {
                            return;
                        }
                    }
                }
            }
            let _ = write_sock.write_all(b"\n{\"jsonrpc\":\"2.0\",\"method\":\"__zion_eof__\"}\n");
            let _ = write_sock.flush();
        })
        .ok();

    // Pump node.exe TCP socket -> parent stdout until node.exe closes socket on __zion_eof__
    let mut stdout = std::io::stdout();
    let mut out_buf = [0u8; 32 * 1024];
    loop {
        match reader.read(&mut out_buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if stdout.write_all(&out_buf[..n]).is_err() || stdout.flush().is_err() {
                    break;
                }
            }
        }
    }

    let _ = child.kill();
    let _ = child.wait();
    std::process::exit(0);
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
