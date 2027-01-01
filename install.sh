#!/usr/bin/env bash
# Installs the toolscore standalone binary. No Node.js required.
# Usage: curl -fsSL https://raw.githubusercontent.com/Aryan-MP/toolscore/main/install.sh | bash
set -euo pipefail

REPO="Aryan-MP/toolscore"
INSTALL_DIR="${TOOLSCORE_INSTALL_DIR:-$HOME/.local/bin}"

os="$(uname -s)"
arch="$(uname -m)"

case "$os" in
  Linux) platform="linux" ;;
  Darwin) platform="macos" ;;
  *) echo "error: unsupported OS '$os'. Use 'npm install -g @aryan_mangod/toolscore' instead" >&2; exit 1 ;;
esac

case "$arch" in
  x86_64|amd64) target="x64" ;;
  arm64|aarch64) target="arm64" ;;
  *) echo "error: unsupported architecture '$arch'" >&2; exit 1 ;;
esac

asset="toolscore-${platform}-${target}"
version="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" | grep -o '"tag_name": *"[^"]*"' | cut -d'"' -f4)"

if [ -z "$version" ]; then
  echo "error: could not resolve latest release" >&2
  exit 1
fi

url="https://github.com/${REPO}/releases/download/${version}/${asset}"
checksums_url="https://github.com/${REPO}/releases/download/${version}/checksums.txt"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "downloading ${asset} (${version})..."
curl -fsSL "$url" -o "$tmp/toolscore"
curl -fsSL "$checksums_url" -o "$tmp/checksums.txt"

# Not every macOS version has sha256sum; shasum ships with all of them.
if command -v sha256sum >/dev/null; then
  hash_cmd="sha256sum"
elif command -v shasum >/dev/null; then
  hash_cmd="shasum -a 256"
else
  echo "error: needs sha256sum or shasum to verify the download" >&2
  exit 1
fi

expected="$(grep "$asset\$" "$tmp/checksums.txt" | cut -d' ' -f1 || true)"
if [ -z "$expected" ]; then
  echo "error: no checksum published for $asset" >&2
  exit 1
fi
actual="$($hash_cmd "$tmp/toolscore" | cut -d' ' -f1)"
if [ "$expected" != "$actual" ]; then
  echo "error: checksum mismatch. Download may be corrupted or tampered with" >&2
  echo "  expected: $expected" >&2
  echo "  actual:   $actual" >&2
  exit 1
fi
echo "checksum verified"

mkdir -p "$INSTALL_DIR"
chmod +x "$tmp/toolscore"
mv "$tmp/toolscore" "$INSTALL_DIR/toolscore"

echo "installed to $INSTALL_DIR/toolscore"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) echo "note: add $INSTALL_DIR to your PATH" ;;
esac
