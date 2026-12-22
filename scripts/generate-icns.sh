#!/bin/zsh
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

mkdir -p "$ROOT_DIR/macos/icons"

# Sync standalone vector master files into macos/icons/ as well
cp "$ROOT_DIR/public/icons/zion-icon-production-white.svg" "$ROOT_DIR/macos/icons/zion-icon-production-white.svg"
cp "$ROOT_DIR/public/icons/zion-icon-test-black.svg" "$ROOT_DIR/macos/icons/zion-icon-test-black.svg"

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

build_icns() {
  local svg_path="$1"
  local out_icns="$2"
  local label="$3"

  local master_png="$WORK_DIR/${label}_1024.png"
  local iconset_dir="$WORK_DIR/${label}.iconset"
  mkdir -p "$iconset_dir"

  echo "Rendering 1024x1024 Apple HIG Dock master PNG for ${label}..."
  /usr/bin/swift "$ROOT_DIR/scripts/build-app-icons.swift" "$svg_path" "$master_png" 1024 --dock-inset

  for sz in 16 32 128 256 512; do
    local sz2=$((sz * 2))
    /usr/bin/sips -z "$sz" "$sz" "$master_png" --out "$iconset_dir/icon_${sz}x${sz}.png" >/dev/null
    if [[ "$sz2" -eq 1024 ]]; then
      cp "$master_png" "$iconset_dir/icon_512x512@2x.png"
    else
      /usr/bin/sips -z "$sz2" "$sz2" "$master_png" --out "$iconset_dir/icon_${sz}x${sz}@2x.png" >/dev/null
    fi
  done

  /usr/bin/iconutil -c icns "$iconset_dir" -o "$out_icns"
  echo "✅ Built $out_icns"
}

build_icns "$ROOT_DIR/public/icons/zion-icon-production-white.svg" "$ROOT_DIR/macos/icons/AppIcon-Production.icns" "production"
build_icns "$ROOT_DIR/public/icons/zion-icon-test-black.svg" "$ROOT_DIR/macos/icons/AppIcon-Test.icns" "test"
