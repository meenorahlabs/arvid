#!/usr/bin/env bash
# Builds arvid-index into the Tauri sidecar folder as arvid-index-<target-triple>.
# Idempotent: skips the build when the output exists and is newer than the
# manifest, the lock, the sources and the app's settings files (`../settings`,
# which the helper takes in when it is compiled) and the edition recorded beside it
# (`<binary>.edition`) is the one asked for in ARVID_EDITION: the door's app id
# is fixed at compile time from it. `-f` / `--force` builds regardless.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# rustup picks the toolchain from the current folder, not from --manifest-path;
# starting here makes the repository's rust-toolchain.toml apply from any caller.
cd "$HERE"
TRIPLE="$(rustc --print host-tuple)"
EXT=""
case "$TRIPLE" in *windows*) EXT=".exe" ;; esac
OUT="$HERE/../src-tauri/binaries"
BIN="$OUT/arvid-index-$TRIPLE$EXT"

case "${1:-}" in
  "") FORCE=0 ;;
  -f|--force) FORCE=1 ;;
  *) echo "usage: $0 [-f|--force]" >&2; exit 2 ;;
esac
EDITION_LINE="edition=${ARVID_EDITION:-}"
if [ "$FORCE" -eq 0 ] && [ -x "$BIN" ] && [ -f "$BIN.edition" ] && [ "$(cat "$BIN.edition")" = "$EDITION_LINE" ] && [ -z "$(find "$HERE/Cargo.toml" "$HERE/Cargo.lock" "$HERE/src" "$HERE/../settings" -newer "$BIN")" ]; then
  echo "up to date: $BIN (skipping cargo; pass -f to force)"
  exit 0
fi

cargo build --release --locked --manifest-path "$HERE/Cargo.toml"
mkdir -p "$OUT"
# Copy to a temp name and move into place so an interrupted build never leaves
# a partial binary that the newer-than check would trust.
cp "${CARGO_TARGET_DIR:-$HERE/target}/release/arvid-index$EXT" "$BIN.tmp"
mv -f "$BIN.tmp" "$BIN"
printf '%s\n' "$EDITION_LINE" > "$BIN.edition"
echo "built: $BIN"
