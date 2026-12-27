fn main() {
    println!("cargo:rerun-if-changed=assets/zion.ico");
    println!("cargo:rerun-if-changed=assets/zion.manifest");
    println!("cargo:rerun-if-changed=assets/tray_32.png");

    // Only invoke rc.exe when compiling on a Windows host so `cargo check --target x86_64-pc-windows-msvc` works cleanly on macOS too.
    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default() == "windows" {
        let mut res = winres::WindowsResource::new();
        res.set_icon("assets/zion.ico");
        res.set_manifest_file("assets/zion.manifest");
        res.set("ProductName", "Zion");
        res.set(
            "FileDescription",
            "Zion — 3D Cinema Camera, Set-Blocking & Guidance-Aware Previz Studio",
        );
        res.set("CompanyName", "NeoMyth.ai");
        res.set("LegalCopyright", "Created by NeoMyth.ai — MIT License");
        let _ = res.compile();
    }
}
