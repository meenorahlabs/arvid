#!/usr/bin/env bash
# Compiles the meeting-capture sidecar into the Tauri sidecar path.
# Tauri resolves sidecars by "<name>-<target-triple>"; this Mac is arm64.
# Idempotent: skips the compile when the output exists and is newer than
# meeting-capture.swift. `-f` / `--force` compiles regardless.
set -euo pipefail
# OUT must match tauri.conf.json `externalBin` and sidecar.rs `sidecar_path()`,
# which both resolve the helper from crates/capture-core/binaries — NOT
# src-tauri/binaries (the old path here, which nothing consumed).
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../../binaries"
TRIPLE="aarch64-apple-darwin"
SRC="$HERE/meeting-capture.swift"
BIN="$OUT/arvid-capture-helper-$TRIPLE"

case "${1:-}" in
  "") FORCE=0 ;;
  -f|--force) FORCE=1 ;;
  *) echo "usage: $0 [-f|--force]" >&2; exit 2 ;;
esac
if [ "$FORCE" -eq 0 ] && [ -x "$BIN" ] && [ -f "$SRC" ] && [ "$BIN" -nt "$SRC" ]; then
  echo "up to date: $BIN (skipping swiftc; pass -f to force)"
  exit 0
fi

mkdir -p "$OUT"
# Compile to a temp name and move into place so an interrupted or failed
# swiftc never leaves a partial binary that the -nt check would trust.
swiftc -O "$SRC" -o "$BIN.tmp"
mv -f "$BIN.tmp" "$BIN"
echo "built: $BIN"
