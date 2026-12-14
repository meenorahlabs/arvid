# Arvid: guide for coding agents

This repository is a copy of Arvid's private repository; changes made here are not merged (see CONTRIBUTING.md).

Arvid records a meeting on your own computer and writes the transcript and a summary. For example, the live text of a meeting is a file, `transcript.txt`, in that meeting's folder.

## Where things are

- `apps/capture/src`: the web UI (React, TypeScript).
- `apps/capture/src-tauri`: the Rust shell around it.
- `apps/capture/index-helper`: the meetings index and its MCP server.
- `apps/capture/plugin`: the assistant plugin.
- `packages/core`: shared TypeScript.
- `crates/capture-core`: audio capture in Rust.
- `infra/google-cloud` and `infra/azure`: the cloud setups.
- `docs/meeting-folder.md` and `docs/privacy.md`: the meeting folder's format, and what leaves the computer.

Some modules of Arvid are not in this repository.

## How the build picks files

A file `X.open.ts` is the one this build uses instead of `X.ts`: `vite.open.config.ts` and `vitest.open.config.ts` resolve to it.

## Build and test

The commands are in CONTRIBUTING.md. Run the tests before a change is called done.
