#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ZION 4.1.x — macOS DMG, OTA .app.zip & Launch Film GitHub Release Publisher
#
# Usage:
#   ./release.sh                 # Build Zion-4.1.0-macOS.dmg + Zion-4.1.0-macOS.app.zip
#   ./release.sh v4.1.0 --push   # Build + publish GitHub Release to neomyth-ai/zion
# ==============================================================================
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

VER="$(node -p 'require("./package.json").version')"
RAW_TAG="${1:-v${VER}}"
DO_PUSH="${2:-}"

DMG_OUT="$ROOT/Zion-${VER}-macOS.dmg"
ZIP_OUT="$ROOT/Zion-${VER}-macOS.app.zip"
FILM_OUT="$ROOT/promo/Zion_Launch_Film_1080p.mp4"

if [[ ! -f "$DMG_OUT" || ! -d "$ROOT/Zion.app" ]]; then
  echo "==> Building Zion.app and $DMG_OUT..."
  zsh "$ROOT/scripts/build-macos-dmg.sh"
fi

echo "==> Packaging OTA auto-update archive ($ZIP_OUT)..."
rm -f "$ZIP_OUT"
/usr/bin/ditto -c -k --keepParent "$ROOT/Zion.app" "$ZIP_OUT"

ls -lh "$DMG_OUT" "$ZIP_OUT"

if [[ "$DO_PUSH" == "--push" ]]; then
  ASSETS=("$DMG_OUT" "$ZIP_OUT")
  if [[ -f "$FILM_OUT" ]]; then
    ASSETS+=("$FILM_OUT")
  fi

  NOTES_FILE="$(mktemp)"
  cat > "$NOTES_FILE" <<EOF
## Zion ${RAW_TAG} — Native macOS & Windows 10/11 3D Cinema Camera, Set-Blocking & Guidance-Aware Previz Studio

[![▶ Watch Launch Film — 1080p HD With Sound](https://img.shields.io/badge/%E2%96%B6%20Watch%20Launch%20Film-1080p%20HD%20With%20Sound-0284C7?style=for-the-badge)](https://github.com/neomyth-ai/zion/releases/download/${RAW_TAG}/Zion_Launch_Film_1080p.mp4)
[![Download ${RAW_TAG} — macOS Apple Silicon DMG (2.1 MB)](https://img.shields.io/badge/Download%20${RAW_TAG}-macOS%20Apple%20Silicon%20DMG%20(2.1%20MB)-FF7A1A?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/neomyth-ai/zion/releases/download/${RAW_TAG}/Zion-${VER}-macOS.dmg)
[![Download ${RAW_TAG} — Windows 10/11 x64 Installer (.exe)](https://img.shields.io/badge/Download%20${RAW_TAG}-Windows%2010%2F11%20x64%20Installer%20(.exe)-0078D4?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/neomyth-ai/zion/releases/download/${RAW_TAG}/Zion-Setup-${VER}-Windows-x64.exe)

### What's New in ${RAW_TAG}
- **Native Windows 10 & Windows 11 Edition (\`x64\` Installer + \`x64\` / \`ARM64\` Portable ZIPs):** Featherlight native Rust desktop app (\`Zion.exe\`) powered by **Microsoft Edge WebView2 Direct3D11** hardware WebGL 2.0, **Windows 11 EcoQoS** \`0.0%\` idle CPU power throttling + \`K32EmptyWorkingSet\` RAM trimming, Win32 Job Object zero-orphan server management, Windows 11 Immersive Dark Titlebar, non-destructive **Windows Recycle Bin** recovery, and a licence-clean **Microsoft Media Foundation H.264 Hardware Encoder (\`ZionAVEncoder.exe\`)** (NVENC / QuickSync / AMF DXGI + inbox MFT fallback, zero GPL).
- **Bi-Directional Agent ↔ Director Shot Editing & Clean Shot Organization:** Jump into any shot created by Claude or an MCP agent via the live **Scene Shot Strip**, tweak camera flight with keyboard (\`WASD/QE\`) or 3D mouse Move/Orbit/Dolly, swap lenses & optical rack-focus (\`Pin Edits → Mark\`), sculpt 3D lights in the **Lighting Studio**, and keep bins clutter-free with automatic \`00_3D_Shots/\` revision history and 1-click **Tidy Loose Files**.
- **Guidance-Aware Control Packs (\`"camera"\` · \`"blocking"\` · \`"full"\`):** Set-only depth on close-ups (\`actorProxy: "none"\`), soft vertical silhouette capsules + lineart on medium/wide shots (\`actorProxy: "capsule"\`), and full clay/depth/skeleton/lineart stunt rigs for **Seedance**, **HappyWan / Wan**, **Veo**, and **Kling**.
- **For AI Agents (Claude · Gemini · Cursor):** 11 native \`zion_*\` MCP tools + \`zion://guide\`, **\`<10 ms\` 1-turn \`Sculta-Pipe\` watertight 3D modeling & 20-format CAD/DCC import**, \`<50 ms\` 180°/head-crop telemetry QA, inline Base64 contact sheets, and \`0 ms\` incremental \`.shotlist.json\` re-renders.
EOF

  if gh release view "$RAW_TAG" --repo "neomyth-ai/zion" >/dev/null 2>&1; then
    gh release upload "$RAW_TAG" "${ASSETS[@]}" --clobber --repo "neomyth-ai/zion"
    gh release edit "$RAW_TAG" --repo "neomyth-ai/zion" --title "Zion ${RAW_TAG} — 3D Cinema Camera, Set-Blocking & AI Agent Previz Studio" --notes-file "$NOTES_FILE"
  else
    gh release create "$RAW_TAG" "${ASSETS[@]}" \
      --repo "neomyth-ai/zion" \
      --title "Zion ${RAW_TAG} — 3D Cinema Camera, Set-Blocking & AI Agent Previz Studio" \
      --notes-file "$NOTES_FILE"
  fi
  rm -f "$NOTES_FILE"
  echo "✅ Published GitHub Release ${RAW_TAG} to https://github.com/neomyth-ai/zion/releases/tag/${RAW_TAG}"
fi
