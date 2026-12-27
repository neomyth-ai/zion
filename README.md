<div align="center">
  <img src="docs/assets/app-icon.png" width="118" alt="Zion 4.2.0 Production App Icon" />
  <h1>Zion</h1>
  <p><strong>The Native macOS &amp; Windows 3D Cinema Camera, Set-Blocking &amp; Guidance-Aware Previz Studio for AI Filmmakers &amp; AI Agents — created by <a href="https://github.com/neomyth-ai">NeoMyth.ai</a></strong></p>

  <p>
    <a href="https://github.com/neomyth-ai/zion/releases/download/v4.2.0/Zion-4.2.0-macOS.dmg">
      <img src="https://img.shields.io/badge/Download%20v4.2.0-macOS%20Apple%20Silicon%20DMG%20(2.1%20MB)-FF7A1A?style=for-the-badge&logo=apple&logoColor=white" alt="Download Zion v4.2.0 macOS Apple Silicon DMG" />
    </a>
    <a href="https://github.com/neomyth-ai/zion/releases/download/v4.2.0/Zion-Setup-4.2.0-Windows-x64.exe">
      <img src="https://img.shields.io/badge/Download%20v4.2.0-Windows%2010%2F11%20Installer%20(.exe)-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Download Zion v4.2.0 Windows 10/11 x64 Installer" />
    </a>
    <a href="https://github.com/neomyth-ai/zion/releases/latest/download/Zion_Launch_Film_1080p.mp4">
      <img src="https://img.shields.io/badge/%E2%96%B6%20Watch%20Launch%20Film-1080p%20HD%20With%20Sound-0284C7?style=for-the-badge" alt="Watch 1080p HD Launch Film With Sound" />
    </a>
    <a href="https://github.com/neomyth-ai/zion/releases/tag/v4.2.0">
      <img src="https://img.shields.io/badge/Release-v4.2.0%20(macOS%20%2B%20Windows%20x64%2FARM64)-3B82F6?style=for-the-badge&logo=github&logoColor=white" alt="GitHub Release v4.2.0" />
    </a>
    <img src="https://img.shields.io/badge/Idle%20Footprint-0.0%25%20CPU%20%C2%B7%20EcoQoS%20%26%20App%20Nap-10B981?style=for-the-badge" alt="0.0% Idle CPU · Windows 11 EcoQoS & macOS App Nap" />
    <img src="https://img.shields.io/badge/AI%20Co--Director-11%20MCP%20Tools%20%2B%20Sculta--Pipe-8B5CF6?style=for-the-badge" alt="11 Native MCP Tools + Sculta-Pipe CAD/3D" />
    <img src="https://img.shields.io/badge/Hardware%20Encoders-AVFoundation%20%26%20Media%20Foundation%20H.264-F59E0B?style=for-the-badge" alt="Licence-Clean Apple AVFoundation & Microsoft Media Foundation Encoders" />
  </p>
</div>

<p align="center">
  <a href="https://github.com/neomyth-ai/zion/releases/latest/download/Zion_Launch_Film_1080p.mp4" title="Click to watch the full 45-second 1080p HD Launch Commercial with 136.4 BPM upbeat score &amp; studio cinema foley">
    <img src="docs/assets/zion-launch-preview.gif" width="100%" alt="Zion v4.1.0 Launch Film Preview — Click for Full 1080p HD Video with Sound" />
  </a>
  <br/>
  <sub><strong>🎬 Official 45s Product Launch Film (For AI Filmmakers &amp; AI Agents)</strong> — <a href="https://github.com/neomyth-ai/zion/releases/latest/download/Zion_Launch_Film_1080p.mp4"><strong>▶ Watch / Download Full 1080p HD Launch Film With Sound ↗</strong></a></sub>
</p>

<p align="center">
  <img src="docs/assets/hero-3d-stage.jpg" width="100%" alt="Zion 4.1.0 — Walkable 3D Cinema Stage with Volumetric Fire, Custom Sculta-Pipe Architecture &amp; Articulated Actors" />
</p>

---

## Why Zion?

Text prompts guess multi-beat camera timing, focal-length parallax, stabilization weight, and 180° spatial continuity — while handing a raw 3D clay mannequin video directly to an AI video model causes stiff "puppet face" acting on close-ups.

**Zion `4.2.0`** gives both **AI Filmmakers** and **AI Agents (Claude, Gemini, Cursor)** a playable **AAA-game 3D cinema camera studio** inside featherlight **native macOS (Apple Silicon Metal + AVFoundation)** and **native Windows 10/11 (x64 & ARM64 Direct3D11 + Media Foundation + EcoQoS)** desktop apps (`0.0%` idle CPU/GPU, zero Electron bloat, zero GPL dependencies) — with **bi-directional Agent ↔ Director shot editing** so you can jump into any AI-built shot and tweak camera angles, lenses, rack-focus, and 3D lighting live:

> **The Core Previz Law:** *Previz decides where the camera is and where people stand. Your prompt and reference stills decide how they act.*

---

## 1. Built for AI Filmmakers

- **AAA 6-DOF Camera Flight & Real 35mm Full-Frame Optics:**
  - Fly with `WASD / QE` + Pointer-Lock (`F`) or unlocked click-drag, Dutch roll (`Z / X / R`), sprint/creep gears, and Subject Target-Lock (`T`) across `9:16` vertical, `16:9` HD, and `2.39:1` anamorphic gates.
  - True `36×24mm` primes (`16mm`, `24mm`, `35mm`, `50mm`, `85mm`, `135mm`, continuous `14–200mm`) with physical **`apertureFStop` bokeh & `focusTargetActorId` rack-focus pulls**.
- **Zero-Jerk Stay & Travel Splines, 36 Auto-Shots & 6 Physical Rigs:**
  - Drop marks (`K`) with cushioned **Stay (`s`)** + **Travel (`s`)** durations over a unified Centripetal Catmull-Rom curve smoothed by a 25-tap Gaussian fluid-mass kernel.
  - **6 Physical Stabilization Rigs:** *3-Axis Gimbal*, *Heavy Technocrane / Jib*, *Organic Handheld*, *Fluid Head Dolly*, *Locked Tripod*, and *Cinema FPV Drone*.
  - **36 Categorized Cinema Shots** & **8 Collision-Safe Stunt Splines** (*180°/360° Orbits, Vertigo Dolly-Zoom, Crane Reveal, Whip-Pan, OTS Dialogue, Low-Angle Hero*).
- **Guidance-Aware Control Packs (`"camera"` · `"blocking"` · `"full"`):**
  - **`"camera"` *(Auto on Close-Ups / ECUs)*:** Exports **set-only 3D depth** (`actorProxy: "none"`), `camera_data.json`, and an honest 5-section `prompt.txt` — zero clay mannequins so your reference stills drive genuine facial acting.
  - **`"blocking"` *(Auto on Medium / Wide Shots)*:** Exports **limb-free soft vertical actor capsules** (`actorProxy: "capsule"`) in `control_depth.mp4` + set-only `control_lineart.mp4` + 2D motion tracks.
  - **`"full"` *(Opt-In Stunts & Fights)*:** Exports articulated `clay`, `depth`, `skeleton`, and `lineart` passes with 14 bone sockets, rigged `.glb` animation clips, and 2-bone arm IK.
  - Drop-in export bundles for **Seedance / Omni**, **HappyWan / Wan VACE**, **Google Veo**, and **Kling**.
- **2D Photo → `320m+` Walkable 3D Stage & Studio Production Hub:**
  - Reconstruct location & cast reference images into 3D stages with animated 3D lights, volumetric fog, fire, glowing lava, working mirrors, 20 poses, procedural breathing/blinks (`life`), and frame-distinct `crowdVariance`.
  - Organize Episodic Series (`9:16`), Films (`16:9` / `2.39:1`), and `01_Locations_&_Cast` vaults inside nested **Episode / Scene / `NOT GOOD` Outtake Bins** with non-destructive macOS Trash recovery.

---

## 2. Built for AI Agents (11 Native MCP Tools + `<10 ms` Sculta-Pipe)

Connect **Claude Desktop, Claude Code, Gemini, or Cursor** in one command (`zion connect-agent`) via Zion's token-authenticated loopback bridge (`127.0.0.1`) and versioned `zion://guide` MCP resource:

1. **`zion_get_catalog_and_state`** — Read live 3D scene state, active project/bin, 18 primitives, 36 shots, 8 stunt splines, 20 poses, 14 bone sockets, and `AVFoundation` encoder status.
2. **`zion_manage_projects`** — Create, edit, trash (`FileManager.trashItem`), and organize productions & reusable `01_Locations_&_Cast` assets.
3. **`zion_build_environment` (+ 1-Turn `Sculta-Pipe` CAD/3D Bridge)** — Build up to `320m+` sets, synthesize custom watertight `1:1` metric `.glb` architecture/props in **`<10 ms`** via inline `scultaCode`, or auto-convert **20 CAD/DCC formats** (`.sculta`, `.step`, `.fbx`, `.obj`, `.stl`, `.3mf`, `.usdz`, `.svg`, `.dxf`, `.blend`).
4. **`zion_place_characters`** — Direct actors with `performance` (`want`, `thought`, `physicality`), `morphology` (`muzzle`, `tail`, `crown`, `horns`), 3D `face` rigs, `life`, `crowdVariance`, on-the-spot turning, and 2-bone arm IK.
5. **`zion_animate_objects_and_lights`** — Animate 6-DOF `transformTrack`, 14-socket `attachTo` weapons/crowns, rigged `.glb` `clipTrack`, lights, and atmosphere.
6. **`zion_choreograph_camera`** — Direct stunt splines, 36 cinema shots, or custom keyframes with speed-ramps, camera impulses, and optical rack-focus pulls.
7. **`zion_verify_shot_telemetry`** — `<50 ms` 3D raycast & framing audit catching 180° axis crossings, cropped heads/crowns, actor-on-actor occlusion, `MECHANICAL_TIMING`, and `NO_PERFORMANCE_DIRECTION`.
8. **`zion_snapshot_frame`** — Render a `720p` / `1080p` check frame in any pass (`clay`, `depth`, `skeleton`, `lineart`, `normal`) and return Base64 JPEG vision inline.
9. **`zion_render_contact_sheet`** — Render a single-shot or multi-shot scene grid contact sheet with `[GUIDANCE: ...]` badges inline in 1 turn.
10. **`zion_export_video`** — Export hardware-encoded `AVFoundation` / `VideoToolbox` H.264 `.mp4` or ProRes 422 `.mov` passes & guidance bundles (`100%` SHA-256 deterministic).
11. **`zion_choreograph_sequence`** — Multi-shot scene director with incremental `.shotlist.json` caching (`onlyChanged: true` skips unchanged shots in `0 ms`) + `zion bench` motion-energy verification.

---

## Install & Quick Start

### Option A — Standalone macOS App (`2.1 MB` DMG · Apple Silicon)
1. Download **[`Zion-4.2.0-macOS.dmg`](https://github.com/neomyth-ai/zion/releases/download/v4.2.0/Zion-4.2.0-macOS.dmg)** and drag **Zion** to **Applications**.
2. *First launch on macOS:* If Gatekeeper prompts on an ad-hoc build, open **System Settings → Privacy & Security → Open Anyway** once.
3. Connect Claude / MCP agents anytime from the menu bar: **Zion → Connect an AI Agent…** (or **Install Command-Line Tool…**).

### Option B — Standalone Windows 10 / Windows 11 App (`x64` Installer & `x64` / `ARM64` Portable)
1. Download **[`Zion-Setup-4.2.0-Windows-x64.exe`](https://github.com/neomyth-ai/zion/releases/download/v4.2.0/Zion-Setup-4.2.0-Windows-x64.exe)** (or portable **[`Zion-4.2.0-Windows-x64-Portable.zip`](https://github.com/neomyth-ai/zion/releases/download/v4.2.0/Zion-4.2.0-Windows-x64-Portable.zip)** / **[`Zion-4.2.0-Windows-arm64-Portable.zip`](https://github.com/neomyth-ai/zion/releases/download/v4.2.0/Zion-4.2.0-Windows-arm64-Portable.zip)**).
2. Zero external prerequisites required — uses Windows 10/11's built-in **Microsoft Edge WebView2 Direct3D11** GPU engine, **Microsoft Media Foundation** hardware DXGI H.264 encoder, **Windows 11 EcoQoS** `0.0%` idle efficiency mode, and a bundled portable Node 20 server runtime.
3. Right-click the **Zion System Tray icon → Connect AI Agent (Claude Desktop MCP)…** (or run `zion connect-agent` in PowerShell).

### Option C — Build & Run from Source
Zion works cross-platform on macOS and Windows (`npm run build` uses `scripts/build-cross-platform.mjs`):

```bash
./scripts/setup.sh   # macOS external ~/.cache/zion-deps setup (or `npm install` on Windows)
npm run dev          # Live studio at http://127.0.0.1:5179
npm run build:dmg    # macOS: Build signed Zion.app + Zion-4.2.0-macOS.dmg
npm test             # Run all 17 P0 golden regression suites
```

### Connect to Claude Code / Terminal CLI
```bash
npm run zion -- connect-agent
claude mcp add zion -- node "$(pwd)/mcp/zion-mcp-server.mjs"

npm run zion -- catalog
npm run zion -- verify --samples 9
npm run zion -- control-pack camera_space --name sc01_sh01 --actor-proxy capsule --fps 24 --res 720p
```

See [`CLAUDE.md`](CLAUDE.md), [`SKILL.md`](SKILL.md), [`THIRD_PARTY.md`](THIRD_PARTY.md), and [`CHANGELOG.md`](CHANGELOG.md) for full documentation.
