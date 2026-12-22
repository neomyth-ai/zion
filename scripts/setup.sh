#!/bin/zsh
set -euo pipefail

# ==============================================================================
# ZION — Reproducible External node_modules Setup (Keeps Deps Out of Cloud Sync)
#
# Why: When the Zion repo lives inside Google Drive / iCloud, storing tens of
# thousands of `node_modules` files inside the synced folder causes sync storms,
# file locks, and broken cross-machine symlinks.
#
# Usage:
#   ./scripts/setup.sh            # Install via `npm ci` in external cache & link
#   ./scripts/setup.sh --check    # Verify external `node_modules` link is healthy
#
# Override external cache root if desired:
#   ZION_DEPS_CACHE="$HOME/.cache/zion-deps" ./scripts/setup.sh
# ==============================================================================
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPS_WORKSPACE="${ZION_DEPS_CACHE:-$HOME/.cache/zion-deps}"
TARGET_NODE_MODULES="$DEPS_WORKSPACE/node_modules"
REPO_NODE_MODULES="$REPO_ROOT/node_modules"

if [[ "${1:-}" == "--check" ]]; then
  if [[ -L "$REPO_NODE_MODULES" && -d "$REPO_NODE_MODULES/three" && -d "$REPO_NODE_MODULES/vite" ]]; then
    echo "✅ Zion external node_modules healthy: $REPO_NODE_MODULES -> $(readlink "$REPO_NODE_MODULES")"
    exit 0
  fi
  echo "⚠️  Zion node_modules missing or broken. Run ./scripts/setup.sh to install." >&2
  exit 1
fi

echo "1/3 Preparing external dependency workspace outside cloud storage:"
echo "    $DEPS_WORKSPACE"
mkdir -p "$DEPS_WORKSPACE"

cp -f "$REPO_ROOT/package.json" "$DEPS_WORKSPACE/package.json"
cp -f "$REPO_ROOT/package-lock.json" "$DEPS_WORKSPACE/package-lock.json"

echo "2/3 Running clean reproducible install (npm ci) in $DEPS_WORKSPACE..."
(
  cd "$DEPS_WORKSPACE"
  npm ci --no-audit --no-fund
)

echo "3/3 Linking $REPO_NODE_MODULES -> $TARGET_NODE_MODULES..."
if [[ -d "$REPO_NODE_MODULES" && ! -L "$REPO_NODE_MODULES" ]]; then
  rm -rf "$REPO_NODE_MODULES"
fi
ln -sfn "$TARGET_NODE_MODULES" "$REPO_NODE_MODULES"

echo "✅ Setup complete! External node_modules linked:"
ls -ld "$REPO_NODE_MODULES"
