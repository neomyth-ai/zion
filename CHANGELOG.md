# Changelog

All notable changes to **Zion** (`zion-camera-lab`) are documented in this file.

## [4.2.0] — 2026-12-27

### Added
- **Native Windows 10 & Windows 11 Edition (`x64` & `ARM64`):**
  - Featherlight native Rust desktop app (`Zion.exe`) powered by **Microsoft Edge WebView2 Direct3D11** hardware WebGL 2.0 rendering, Windows 11 Immersive Dark Titlebar (`DWMWA_USE_IMMERSIVE_DARK_MODE`), Per-Monitor-V2 HiDPI scaling, and System Tray quick-actions (*Open Workspace Folder*, *Connect Claude Desktop MCP*, *Check for Updates*).
  - **EcoQoS Zero-Drain Idle Architecture:** Automatic Windows 11 Efficiency Mode (`PROCESS_POWER_THROTTLING_EXECUTION_SPEED`) + `K32EmptyWorkingSet` RAM trimming when unfocused or minimized (`0.0%` idle CPU drain), and Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) zero-console (`CREATE_NO_WINDOW`) server management guaranteeing zero orphan background processes.
  - **Licence-Clean Microsoft Media Foundation H.264 Hardware Encoder (`ZionAVEncoder.exe`):** Hardware-accelerated `IMFSinkWriter` + `IMFSourceReader` (`MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS` for NVIDIA NVENC, Intel QuickSync, and AMD AMF with automatic inbox Microsoft H.264 MFT fallback), deterministic ISO BMFF header normalization, HUD-badged animatic assembly, and non-destructive **Windows Recycle Bin** (`SHFileOperationW` `FOF_ALLOWUNDO` + `$Recycle.Bin` Put-Back) project deletion.
  - **Zero-Prerequisite Inno Setup Installer & Portable Bundles:** `Zion-Setup-4.2.0-Windows-x64.exe`, `Zion-4.2.0-Windows-x64-Portable.zip`, and `Zion-4.2.0-Windows-arm64-Portable.zip` with bundled portable Node 20 runtime, native `zion.exe` CLI / `--mcp` wrapper, and headless Microsoft Edge Direct3D11 background render fallback.
- **Bi-Directional Agent ↔ Director Shot Editing & Clean Shot-Package Organization:**
  - Live **Scene Shot Strip** (`SceneShotStrip.tsx`), **3D Lighting & Atmosphere Studio** (`LightingStudioPanel.tsx`), optical aperture/rack-focus/Dutch-roll keyframe editing (`Pin Edits → Mark`), non-destructive `00_3D_Shots/<ShotName>.zion.json` + `_revisions/` history, grouped Shot Cards + 1-click **Tidy Loose Files** in Production Explorer, full 3D Mouse/Trackpad Move (`Shift+Drag` / `Right-Drag`), Orbit (`Alt+Drag`), and Dolly (`Scroll`), and MCP `list_shots` / `load_shot` / `tidy_folder` actions.

## [4.1.0] — 2026-12-22

### Added
- **Guidance-Aware Previz & Control Packs (`M0.1`, `M0.2`, `A0.1`):** Per-shot `guidance: "camera" | "blocking" | "full"` with automatic mid-frame head-height selection (`> 20%` → `"camera"`, `<= 20%` → `"blocking"`), limb-free `actorProxy: "capsule" | "none"` rendering, and `camera_space` / `seedance_omni` / `happywan_clip_bundle` packs that never leak clay mannequins into close-up acting references.
- **Honest Physical Prompt Writer & Performance Direction (`M0.3`):** 5-section `prompt.txt` (`CONTROL USE`, `SHOT` measured from actual 3D camera motion, `PERFORMANCE` from `want`/`thought`/`physicality`, `SCENE`, `NEGATIVE`) + `NO_PERFORMANCE_DIRECTION` telemetry audit.
- **Natural Timing, Procedural Life & Crowd Variance (`M0.4`, `A0.2`, `A0.3`):** Default `easeInOut` and weighted `settle` (`<= 5%` overshoot) easing, `MECHANICAL_TIMING` telemetry flag, deterministic breathing/weight-shift/blink `life` layer, and seeded per-group `crowdVariance` across `actionTrack`, `motionPath`, and multi-shot `carryActorEndPositions`.
- **Licence-Clean Native macOS Encoder (`M0.6`):** Apple Silicon `AVFoundation` / `VideoToolbox` H.264 `.mp4` and ProRes 422 `.mov` encoder (`ZionAVEncoder.swift`) with 100% SHA-256 deterministic container normalization, zero GPL/`libx264` dependencies, and `THIRD_PARTY.md` / Acknowledgements window.
- **Licence-Clean 1-Turn Sculta-Pipe & 20-Format CAD/DCC Bridge:** External subprocess bridge (`server/scultaBridge.ts`) supporting inline `scultaCode` watertight 3D modeling in `<10 ms` at `1:1` metric scale (`preserveMetricScale: true`) and universal conversion across `.sculta`, `.step`, `.fbx`, `.obj`, `.stl`, `.3mf`, `.usdz`, `.svg`, `.dxf`, and `.blend`.
- **Commercial macOS Hardening, Security, Trash Recovery & Updater (`M0.5`, `M0.7`–`M0.9`, `A0.4`–`A0.6`):** Unified `4.1.0` Hardened Runtime dual Production/Test DMG pipeline (`Zion-4.1.0-macOS.dmg`), `127.0.0.1` Keychain/file `.api_token` security + auto-port fallback (`runtime.json`), non-destructive `FileManager.trashItem` project deletion, schema version `4.1` migrations with `.bak-*` backups, Sparkle-2 compatible EdDSA (`Curve25519`) auto-updater with mid-export relaunch guard, and `zion bench` motion-energy benchmark CLI.
- **Unified `ZION_HOME` & `config.json` Workspace Resolution + Reproducible Setup:** Resolution chain (`ZION_HOME` → `~/Library/Application Support/Zion/config.json` `workspaceRoot` → `My Drive/NeoMyth.ai/All Repos/Zion` → `~/Movies/Zion Camera Lab`), startup root logging, in-app **About & Workspace Settings** modal, non-silent missing-folder warning banner with native **"Choose Folder"** picker, and `./scripts/setup.sh` external `~/.cache/zion-deps` installer.

## [4.0.0] — 2026-12-17

### Added
- **Inline Agent Vision:** Base64 inline JPEG responses on `zion_snapshot_frame` and multi-shot `zion_render_contact_sheet`.
- **6-DOF Object Animation & Anatomical Sockets:** `transformTrack` (position, Euler rotation, scale, visibility) on any prop or actor, plus 1-command `attachTo` across 14 anatomical sockets (`right_hand`, `left_hand`, `crown`, `head`, `weapon_tip`, `tail_tip`, etc.).
- **Rigged `.glb` Animation, Creature Morphology & 2-Bone Arm IK:** `SkinnedMesh` + `AnimationMixer` `clipTrack` with preserved PBR materials, `muzzle`/`tail`/`crown`/`horns` morphology, 3D `face` rigs, on-the-spot `facingYawDeg`/`turnToActorId`, and analytical 2-bone arm IK (`leftHandTarget` / `rightHandTarget`).
- **Dynamic Lights, Rack Focus, VFX & 320m+ Epic Stages:** Animated 3D lights + `pitch_dark` atmosphere, physical aperture DoF & rack-focus pulls, deterministic `fire`, `lava`, `smoke_volume`, and `mirror` primitives, auto-fitted `4096²` shadow bounds, incremental `.shotlist.json` sequence caching (`onlyChanged: true`), and closed-loop 180° / head-crop / actor-occlusion telemetry checks.

## [2.0.0] — 2026-12-16

### Added
- **Production Hub & Nested Episode / `NOT GOOD` Bins:** Project creation, editing, nested folder trees, Reusable Cast & Location Vault (`01_Locations_&_Cast`), and non-destructive `NOT GOOD` outtake routing.
- **Standalone macOS `.app` & 11-Tool MCP + CLI Agent Bridge:** Zero-dependency Node HTTP/SSE server, demand-driven `0%` idle WebGL rendering, and headless Metal Chrome background export worker.
