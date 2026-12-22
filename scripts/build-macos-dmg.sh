#!/bin/zsh
set -euo pipefail

# ==============================================================================
# ZION Commercial v1 (4.1.x) — macOS App, Hardened Runtime Signing & Notarisation
# Supports: ZION_ENV=production (default) | test | both
# ==============================================================================
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

ZION_VERSION="$(node -p 'require("./package.json").version')"
ENTITLEMENTS_PATH="$ROOT_DIR/macos/Zion.entitlements"

if [[ ! -f "$ENTITLEMENTS_PATH" ]]; then
  echo "ERROR: Missing entitlements file at $ENTITLEMENTS_PATH" >&2
  exit 1
fi

echo "1/6 Building production WebGL frontend & AVFoundation encoder (Zion v${ZION_VERSION})..."
if [[ "${ZION_SKIP_WEB_BUILD:-0}" != "1" ]]; then
  npm run build
fi

if [[ ! -f "$ROOT_DIR/macos/icons/AppIcon-Production.icns" || ! -f "$ROOT_DIR/macos/icons/AppIcon-Test.icns" ]]; then
  echo "Generating Retina .icns bundles from vector SVGs..."
  zsh "$ROOT_DIR/scripts/generate-icns.sh"
fi

# Resolve Developer ID Application signing identity (env override -> Keychain lookup -> local ad-hoc fallback)
SIGN_IDENTITY="${ZION_DEVELOPER_ID:-}"
if [[ -z "$SIGN_IDENTITY" ]]; then
  DETECTED_ID="$(/usr/bin/security find-identity -v -p codesigning 2>/dev/null | grep -m 1 'Developer ID Application:' | sed -E 's/.*"([^"]+)".*/\1/' || true)"
  if [[ -n "$DETECTED_ID" ]]; then
    SIGN_IDENTITY="$DETECTED_ID"
  fi
fi

USING_DEVELOPER_ID=0
if [[ -n "$SIGN_IDENTITY" && "$SIGN_IDENTITY" != "-" ]]; then
  USING_DEVELOPER_ID=1
  echo "🔐 Code-signing identity: $SIGN_IDENTITY (Hardened Runtime + Timestamp)"
else
  SIGN_IDENTITY="-"
  if [[ "${ZION_REQUIRE_NOTARISATION:-0}" == "1" ]]; then
    echo "ERROR: ZION_REQUIRE_NOTARISATION=1 requires a valid Developer ID Application identity (set ZION_DEVELOPER_ID)." >&2
    exit 1
  fi
  echo "⚠️  No Developer ID Application certificate found in Keychain; using local ad-hoc Hardened Runtime signature (--sign -)."
fi

build_variant() {
  local target_env="$1"
  local stage_root
  stage_root="$(mktemp -d)"

  local app_bundle_name icns_src out_dmg_name vol_title bundle_display bundle_id
  if [[ "$target_env" == "test" ]]; then
    app_bundle_name="Zion Test.app"
    icns_src="$ROOT_DIR/macos/icons/AppIcon-Test.icns"
    out_dmg_name="Zion-${ZION_VERSION}-Test-macOS.dmg"
    vol_title="Zion ${ZION_VERSION} Test — NeoMyth.ai"
    bundle_display="Zion Test"
    bundle_id="ai.neomyth.zion.test"
  else
    app_bundle_name="Zion.app"
    icns_src="$ROOT_DIR/macos/icons/AppIcon-Production.icns"
    out_dmg_name="Zion-${ZION_VERSION}-macOS.dmg"
    vol_title="Zion ${ZION_VERSION} — NeoMyth.ai"
    bundle_display="Zion"
    bundle_id="ai.neomyth.zion"
  fi

  local app_stage="$stage_root/dmg-contents/$app_bundle_name"
  mkdir -p "$app_stage/Contents/MacOS"
  mkdir -p "$app_stage/Contents/Resources/app"

  echo "2/6 [$target_env] Bundling standalone production server (esbuild)..."
  node --preserve-symlinks -e '
  const esbuild = require("esbuild");
  esbuild.buildSync({
    entryPoints: ["server/standaloneServer.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    outfile: process.argv[1],
  });
  ' "$app_stage/Contents/Resources/app/server.mjs"

  cp -R "$ROOT_DIR/dist" "$app_stage/Contents/Resources/app/dist"
  mkdir -p "$app_stage/Contents/Resources/app/cli" "$app_stage/Contents/Resources/app/mcp" "$app_stage/Contents/Resources/app/docs" "$app_stage/Contents/Resources/app/src/shared"
  cp "$ROOT_DIR/cli/zion.mjs" "$app_stage/Contents/Resources/app/cli/zion.mjs"
  cp "$ROOT_DIR/mcp/zion-mcp-server.mjs" "$app_stage/Contents/Resources/app/mcp/zion-mcp-server.mjs"
  cp "$ROOT_DIR/src/shared/crowdVariance.mjs" "$app_stage/Contents/Resources/app/src/shared/crowdVariance.mjs"
  cp "$ROOT_DIR/docs/AGENT_GUIDE.md" "$app_stage/Contents/Resources/app/docs/AGENT_GUIDE.md"
  cp "$ROOT_DIR/THIRD_PARTY.md" "$app_stage/Contents/Resources/THIRD_PARTY.md"
  cp "$ROOT_DIR/THIRD_PARTY.md" "$app_stage/Contents/Resources/app/THIRD_PARTY.md"
  chmod +x "$app_stage/Contents/Resources/app/cli/zion.mjs" "$app_stage/Contents/Resources/app/mcp/zion-mcp-server.mjs"

  cp "$ROOT_DIR/macos/Info.plist" "$app_stage/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString '${ZION_VERSION}'" "$app_stage/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion '${ZION_VERSION}'" "$app_stage/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName '${bundle_display}'" "$app_stage/Contents/Info.plist" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Set :CFBundleName '${bundle_display}'" "$app_stage/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier '${bundle_id}'" "$app_stage/Contents/Info.plist"
  cp "$icns_src" "$app_stage/Contents/Resources/AppIcon.icns"

  echo "3/6 [$target_env] Compiling native Apple Silicon Cocoa + WebKit + AVFoundation binaries..."
  /usr/bin/swiftc -O -target arm64-apple-macos13.0 "$ROOT_DIR/macos/ZionAVEncoder.swift" \
    -framework Foundation \
    -framework AVFoundation \
    -framework CoreMedia \
    -framework CoreVideo \
    -framework CoreGraphics \
    -framework ImageIO \
    -o "$app_stage/Contents/MacOS/ZionAVEncoder"

  /usr/bin/swiftc -O -target arm64-apple-macos13.0 \
    "$ROOT_DIR/macos/ZionUpdater.swift" \
    "$ROOT_DIR/macos/ZionApp.swift" \
    -framework Cocoa \
    -framework WebKit \
    -o "$app_stage/Contents/MacOS/Zion"

  chmod +x "$app_stage/Contents/MacOS/ZionAVEncoder" "$app_stage/Contents/MacOS/Zion"

  echo "4/6 [$target_env] Inside-out code signing ($app_bundle_name) with Hardened Runtime & minimal entitlements..."
  /usr/bin/xattr -cr "$app_stage"
  local ts_flag=()
  if [[ "$USING_DEVELOPER_ID" == "1" ]]; then
    ts_flag=(--timestamp)
  fi

  /usr/bin/codesign --force "${ts_flag[@]}" --options runtime --entitlements "$ENTITLEMENTS_PATH" --sign "$SIGN_IDENTITY" "$app_stage/Contents/MacOS/ZionAVEncoder"
  /usr/bin/codesign --force "${ts_flag[@]}" --options runtime --entitlements "$ENTITLEMENTS_PATH" --sign "$SIGN_IDENTITY" "$app_stage/Contents/MacOS/Zion"
  /usr/bin/codesign --force "${ts_flag[@]}" --options runtime --entitlements "$ENTITLEMENTS_PATH" --sign "$SIGN_IDENTITY" "$app_stage"
  /usr/bin/codesign --verify --deep --strict "$app_stage"

  rm -rf "$ROOT_DIR/$app_bundle_name"
  cp -R "$app_stage" "$ROOT_DIR/$app_bundle_name"

  echo "5/6 [$target_env] Building drag-to-Applications disk image ($out_dmg_name)..."
  ln -s /Applications "$stage_root/dmg-contents/Applications"
  local out_dmg="$ROOT_DIR/$out_dmg_name"
  rm -f "$out_dmg"
  /usr/bin/hdiutil create \
    -volname "$vol_title" \
    -srcfolder "$stage_root/dmg-contents" \
    -ov \
    -format UDZO \
    "$out_dmg" >/dev/null

  if [[ "$USING_DEVELOPER_ID" == "1" ]]; then
    /usr/bin/codesign --force --timestamp --sign "$SIGN_IDENTITY" "$out_dmg"
  fi

  # 6/6 Notarise & Staple ONLY Production builds!
  if [[ "$target_env" == "production" ]]; then
    if [[ "$USING_DEVELOPER_ID" == "1" ]]; then
      if [[ -n "${ZION_NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
        echo "6/6 [$target_env] Submitting $out_dmg_name to Apple Notary Service (profile: $ZION_NOTARY_KEYCHAIN_PROFILE)..."
        xcrun notarytool submit "$out_dmg" --keychain-profile "$ZION_NOTARY_KEYCHAIN_PROFILE" --wait
        xcrun stapler staple "$out_dmg"
        /usr/sbin/spctl -a -vv -t open --context context:primary-signature "$out_dmg"
      elif [[ -n "${ZION_APPLE_ID:-}" && -n "${ZION_TEAM_ID:-}" && -n "${ZION_APP_SPECIFIC_PASSWORD:-}" ]]; then
        echo "6/6 [$target_env] Submitting $out_dmg_name to Apple Notary Service (Apple ID: $ZION_APPLE_ID)..."
        xcrun notarytool submit "$out_dmg" \
          --apple-id "$ZION_APPLE_ID" \
          --team-id "$ZION_TEAM_ID" \
          --password "$ZION_APP_SPECIFIC_PASSWORD" \
          --wait
        xcrun stapler staple "$out_dmg"
        /usr/sbin/spctl -a -vv -t open --context context:primary-signature "$out_dmg"
      elif [[ "${ZION_REQUIRE_NOTARISATION:-0}" == "1" ]]; then
        echo "ERROR: ZION_REQUIRE_NOTARISATION=1 set, but ZION_NOTARY_KEYCHAIN_PROFILE (or ZION_APPLE_ID/ZION_TEAM_ID/ZION_APP_SPECIFIC_PASSWORD) is missing." >&2
        rm -rf "$stage_root"
        exit 1
      else
        echo "6/6 [$target_env] Skipping notarisation (set ZION_NOTARY_KEYCHAIN_PROFILE to notarise & staple)."
      fi
    else
      echo "6/6 [$target_env] Skipping Apple notarisation on local ad-hoc build."
    fi
  else
    echo "6/6 [$target_env] Test build intentionally not notarised (only Production is notarised for external distribution)."
  fi

  rm -rf "$stage_root"
  echo "✅ Built $app_bundle_name & $out_dmg_name:"
  ls -lh "$out_dmg"
}

ZION_BUILD_ENV="${ZION_ENV:-production}"
if [[ "$ZION_BUILD_ENV" == "both" ]]; then
  build_variant "production"
  build_variant "test"
elif [[ "$ZION_BUILD_ENV" == "test" ]]; then
  build_variant "test"
else
  build_variant "production"
fi
