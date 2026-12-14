# meeting-capture — standalone meeting-audio capture sidecar

Captures both sides of a meeting on macOS (system Core Audio tap + optional mic),
mixes to mono, resamples to 24 kHz, and streams raw PCM. **No dependencies on any
host application** — drive it from any language over stdio.

## Contract
- **stdin** — one JSON line of options (optional):
  `{"includeMic": true, "micDeviceUID": "<uid>"}`. `includeMic:false` = remote
  only. Omit `micDeviceUID` to use the system default input.
- **stdout** — raw PCM: **24000 Hz, 1 channel, Int16 little-endian, no framing.**
  The byte stream *is* the audio (~48 KB/s).
- **stderr** — one JSON object per line: `{"event":"started"}`,
  `{"event":"levels","peak":<0..1>}` (~1/s), `{"event":"stopped"}`,
  `{"event":"error","reason":"<code>"}`.
- **stop** — close stdin (EOF) or kill the process.

## Requirements / notes
- macOS 14.2+ (Core Audio process-tap API). Needs the host's audio-capture TCC
  permission (the system-wide tap captures all output).
- **Use headphones:** on speakers the mic re-records the remote voices (echo).
- Build: `./build.sh` (compiles to the Tauri sidecar path for this repo; skips when
  the output is newer than the source, `-f` forces a rebuild). To reuse
  elsewhere, compile `meeting-capture.swift` with `swiftc -O` and consume stdout.

## Extracting into another project
Copy this folder. The only repo-specific line is the output path in `build.sh`;
`meeting-capture.swift` is self-contained and host-agnostic.
