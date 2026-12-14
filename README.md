# Arvid

<img src="apps/capture/src-tauri/icons/128x128@2x.png" width="96" alt="Arvid">

Arvid records your meetings on your own computer and writes the transcript and a summary.

![Arvid's Capture screen before a meeting](docs/images/arvid.png)

## What it does

- Records both sides of a meeting: your microphone, and the other side from Teams, Zoom, Meet or any other app.
- Shows the transcript live, and writes a summary when the meeting ends.
- Keeps your notes, photos and screenshots with the meeting, each picture with a short description.
- Finds any meeting again by what was said, written or shown.
- Lets Claude and Codex search and read your meetings, through the Arvid plugin.
- Keeps every meeting as a folder of plain files that any program can read ([the format](docs/meeting-folder.md)).

## Download

Arvid for Mac and Windows: https://arvid.help/download. It works with an Arvid account, or with your company's own Google Cloud or Azure.

## What runs where

The recording is always made on your computer. Where the AI runs depends on your setup:

| | Your own cloud | An Arvid account |
|---|---|---|
| Recording | Your computer | Your computer |
| Transcript, summary, picture descriptions | Your company's Google Cloud (Vertex AI, EU) or Azure (EU data zone) | Arvid's platform |
| Meeting files | Your computer (`Documents/Arvid`), plus your own Azure storage if the setup names it | Your computer. Arvid's platform keeps a temporary copy until the meeting is saved on your computer, then deletes it. |
| Sign-in | Your company's Google Workspace or Microsoft account | Your Arvid account |

Step by step: [docs/privacy.md](docs/privacy.md).

## Your own cloud

Your IT person follows a step-by-step guide (Terraform plus a runbook) once: [Google Cloud](infra/google-cloud/README.md) · [Azure](infra/azure/README.md). They then give the people who use Arvid two setup files, `ai.json` and `oauth-clients.json`. Each person opens Settings, Account, Import setup files, picks both files, checks where meetings will be processed, and signs in with their work account.

More at https://arvid.help/own-cloud.

## Contributing

This repository is updated from Arvid's private repository, so pull requests are not merged here. Bugs and questions go to [Issues](../../issues). How to build and test: [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

MIT, see `LICENSE`. Third-party notices are in `THIRD-PARTY-NOTICES.md`. The name Arvid and its logo are not covered by the licence: [TRADEMARKS.md](TRADEMARKS.md). Security: [SECURITY.md](SECURITY.md). Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
