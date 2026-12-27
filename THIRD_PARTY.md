# Third-Party Notices & Acknowledgements

**Zion — 3D Cinema Camera & Previz Lab (NeoMyth.ai)**

Zion bundles zero GPL binaries and zero `libx264` or FFmpeg executables. All video encoding and animatic assembly run directly through operating-system native media frameworks:
- **macOS:** Apple `AVFoundation`, `VideoToolbox`, `CoreMedia`, `CoreVideo`, `CoreGraphics`, and `ImageIO` (H.264 `.mp4` and Apple ProRes 422 `.mov`).
- **Windows 10 & Windows 11:** Microsoft `Media Foundation` (`IMFSinkWriter`, `IMFSourceReader`, `MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS` DXGI hardware acceleration with built-in inbox H.264 MFT fallback).

---

## 1. Runtime Open-Source Dependencies

| Component | Version | Licence | Upstream | Role in Zion |
| :--- | :--- | :--- | :--- | :--- |
| **Three.js** (`three`) | `^0.177.0` | MIT | https://github.com/mrdoob/three.js | 3D WebGL viewport, scene graph, GLTF/GLB loader, shadow maps, and custom GLSL control-pass shaders |
| **React** (`react`, `react-dom`) | `^19.1.0` | MIT | https://github.com/facebook/react | Studio UI components, timeline choreographer, and Production Hub |
| **Lucide Icons** (`lucide-react`) | `^0.511.0` | ISC | https://github.com/lucide-icons/lucide | Vector interface icons |

---

## 2. Build-Time Tooling (Not Distributed as Separate Binaries)

| Tool | Version | Licence | Upstream | Usage |
| :--- | :--- | :--- | :--- | :--- |
| **Vite** (`vite`, `@vitejs/plugin-react`) | `^6.3.5` | MIT | https://github.com/vitejs/vite | Frontend bundle compilation |
| **esbuild** | `^0.25.x` | MIT | https://github.com/evanw/esbuild | Standalone Node server bundling |
| **TypeScript** (`typescript`) | `~5.8.3` | Apache-2.0 | https://github.com/microsoft/TypeScript | Static type checking |

---

## 3. macOS Native System Frameworks

Zion's macOS shell (`Zion`) and native video encoder (`ZionAVEncoder`) link exclusively against Apple macOS SDK system frameworks provided by the operating system:

- `Cocoa` & `AppKit` — native macOS windowing, menus, sheets, and Finder Trash integration
- `WebKit` (`WKWebView`) — embedded WebGL 2.0 rendering view
- `AVFoundation` & `VideoToolbox` — hardware-accelerated H.264 (`avc1`, BT.709) and Apple ProRes 422 (`apcn`) encoding and multi-segment animatic assembly
- `CoreMedia`, `CoreVideo`, `CoreGraphics`, & `ImageIO` — pixel-buffer management, JPEG frame decoding, and HUD badge compositing
- `Security` & `CryptoKit` — Keychain API token storage, SHA-256 frame hashing, and Ed25519 (`Curve25519`) update signature verification

---

## 4. Windows 10 & Windows 11 Native System APIs & Open-Source Rust Crates

Zion's native Windows shell (`Zion.exe`), CLI (`zion.exe`), and Media Foundation video encoder (`ZionAVEncoder.exe`) use Microsoft Windows OS APIs and MIT/Apache-2.0 Rust crates (plus the official MIT-licensed Node.js 20 runtime when bundled in the standalone installer):

- **Microsoft Windows OS Frameworks:** `Media Foundation` (`mfplat.dll`, `mfreadwrite.dll`), `Microsoft Edge WebView2` (Direct3D11 hardware WebGL 2.0), `Desktop Window Manager` (`dwmapi.dll` immersive dark titlebar), `Win32 Job Objects & EcoQoS Power Throttling` (`kernel32.dll`), and `Windows Shell Recycle Bin` (`shell32.dll` `SHFileOperationW`).
- **Rust Crates (MIT / Apache-2.0):** `tao`, `wry`, `tray-icon`, `windows`, `windows-sys`, `serde`, `serde_json`, `image`, `sha2`, `getrandom`, and `ureq`.

---

## 5. Mathematical & Shader Provenance

All shaders and numerical solvers in `src/three/` and `src/shared/` were written from first principles for Zion using standard published mathematical formulations:

- **Centripetal Catmull-Rom Splines:** Barry & Goldman (1988) alpha-0.5 parameterization for cusp-free 3D camera and actor trajectories.
- **Vogel Disk Spiral Sampling:** Golden-angle (`pi * (3 - sqrt(5))`) 24-tap aperture kernel in `src/three/dofPostProcess.ts` for optical circle-of-confusion blur.
- **Sobel Edge & Linear Depth Passes:** Standard 3x3 Sobel luminance gradient operator and camera-space linear depth normalization (`[near..far] -> [1..0]`).
- **Two-Bone Analytical Limb IK:** Law-of-cosines elbow bend and swing-twist shoulder alignment in `src/three/clayBuilder.ts`.
- **Perlin / Value Lattice Noise:** SplitMix32 integer hash over 1D/3D cubic-Hermite lattice intervals for deterministic procedural breathing, sway, and crowd timing offsets.
