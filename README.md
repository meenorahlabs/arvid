# Arvid

<img src="apps/capture/src-tauri/icons/128x128@2x.png" width="96" alt="Arvid">

Arvid records your meetings on your own computer and writes the transcript and a summary.

![Arvid's Capture screen before a meeting](docs/images/arvid.png)

This repository is a copy. Arvid is developed in a private repository, and this one is updated from it. Pull requests are not merged here; bugs and questions go to [Issues](../../issues). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Download

Download Arvid for Mac or Windows at https://arvid.help/download. This build signs in to an Arvid account. A company that runs its own cloud imports its setup files in Settings instead (see [Your own cloud](#your-own-cloud)).

## What runs where

For example: you record a meeting, and the sound goes to your company's own Google Cloud, or to Arvid's platform if you use an Arvid account. The recording itself is always made on your computer.

| | Your own cloud | An Arvid account |
|---|---|---|
| Recording | On your computer | On your computer |
| Live transcript, summary, picture descriptions | Your company's Google Cloud (Vertex AI, EU) or Azure (EU data zone) | Arvid's platform |
| Meeting files | On your computer, in `Documents/Arvid`; a copy in your own Azure storage when the setup names one | On your computer; see the account's privacy page |
| Sign-in | Your company's Google Workspace or Microsoft account | Your Arvid account |
| A server of ours in between | None | Arvid's platform |

The details, step by step, are in [docs/privacy.md](docs/privacy.md).

## Your own cloud

An IT person runs the setup once and gives the people who use Arvid two setup files, `ai.json` and `oauth-clients.json`. Each person opens Settings, Account, Import setup files, picks both files, checks where meetings will be processed, and signs in with their work account.

- Google Cloud: [`infra/google-cloud/`](infra/google-cloud/README.md).
- Azure: [`infra/azure/`](infra/azure/README.md).

More at https://arvid.help/own-cloud.

## The meeting folder

Each meeting is a folder of plain files that any program can read. The format is in [docs/meeting-folder.md](docs/meeting-folder.md).

## What it does not do yet

With your own cloud, two parts of the app do nothing yet: the "Translate to" choice for an online meeting, and the Upload tab, which needs a server that is not part of this repository. With an Arvid account, both are hidden, and "Add a recording" takes a sound file instead.

## Build

To build Arvid yourself, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

The code is MIT, see `LICENSE`. Third-party notices are in `THIRD-PARTY-NOTICES.md`. Some modules of Arvid are not in this repository; the app here is complete without them. The name Arvid and its logo are not covered by the licence, see [TRADEMARKS.md](TRADEMARKS.md).

Security: [SECURITY.md](SECURITY.md). Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
