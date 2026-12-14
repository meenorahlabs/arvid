# Contributing

## How this repository works

Every commit here is named `from private @ <id>`: it is a copy of the open files of Arvid's private repository at that commit. The whole tree is replaced at each copy, so a change made here directly would be overwritten.

Pull requests are not merged here. Open an issue instead: describe the bug or the change, and we take it into the private repository. Code from outside is not taken in, so no CLA or sign-off is asked for.

## Bugs

Bugs and questions go to [Issues](../../issues), with the form. Never paste meeting content, transcripts, names or keys into an issue.

A security problem is not an issue: see [SECURITY.md](SECURITY.md).

## Build it

For example, on a Mac: `npm ci`, then `cd apps/capture`, then `npm run tauri:open`. The app is built into `target/open/release/bundle/` at the repository root.

The build has its own app id and keeps its meetings in `Documents/Arvid` (`Documents\Arvid` on Windows), but it is also named Arvid: on a computer that has Arvid installed, run it only in another user's account.

**macOS.** You need the Xcode command line tools, Rust (the version in `rust-toolchain.toml`; rustup installs it), Node 25 and bun.

```
npm ci
cd apps/capture
npm run tauri:open
```

**Windows.** You need Rust (rustup), the Visual Studio C++ build tools, Node 25 and bun. The installer is an NSIS `.exe` in `target/release/bundle/nsis/`. It is not Authenticode-signed, so Windows SmartScreen warns on the first install.

```
npm ci
cd apps/capture
npx tauri build --config tauri.open.conf.json -- --no-default-features
```

## Run the checks

For example, the open tests, from `apps/capture`:

```
npx vitest run --config vitest.open.config.ts
```

The other checks, from the repository root:

```
npx tsc --noEmit -p apps/capture/tsconfig.open.json
npx tsc --noEmit -p packages/core
cargo check -p arvid-capture --no-default-features
```

On a fresh checkout, run `npm run pretauri:open` in `apps/capture` once before `cargo check`, so the helper program exists.

## Updates

A plain build does not update itself. A build can get an update address and its public key at build time, as a second `--config` file with `plugins.updater.endpoints`, `plugins.updater.pubkey` and `bundle.createUpdaterArtifacts`. The address must serve Tauri's static update file (a `latest.json`), and such a build needs the private key and its password in `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, or it fails at the signing step. Installed copies then check that address soon after launch and every few hours, show a line when there is a newer version, and install it when the person clicks. They accept only updates signed with the matching key.
