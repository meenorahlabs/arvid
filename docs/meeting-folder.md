# The meeting folder

This describes the folder Arvid keeps for each meeting, for anyone who reads one. Everything about a meeting that is not in your head is in this folder. A person, a script or another program can read it without Arvid running.

## Where it is

Each meeting has its own folder, `events/<name>_<date>_<time>/`, under the meetings folder of the build that recorded it. For example `events/weekly-sync_2026-12-05_090000/`. The folder name is made from the meeting's name and the local time it started; nothing reads meaning into it, so a reader should take everything it needs from the files inside.

## The files

Not every folder has every file. A file is there only when something made it.

- `meeting.json`: the details of the meeting. It is described key by key below.
- `transcript.txt`: what was said, as it was said. It starts with a short header when the meeting has a name, participants, a topic or references.
- `translated_<lang>.txt`: the transcript in another language, one file per language.
- `summary_<lang>.txt`: the summary, one file per language.
- `notes.txt`: the notes the person wrote during the meeting.
- `visual.txt`: the descriptions of the pictures added during the meeting, one line each.
- `photo_NN.<ext>`: the pictures themselves, numbered in the order they were added.
- `audio_*.mp3`: the recorded audio of a meeting (`audio_source.mp3`, or `audio_you.mp3` and `audio_them.mp3` for a meeting with two sides). Arvid keeps no voice files: it removes them when the meeting has ended and its transcript is saved, and keeps them when the transcript is empty. Meetings that ended on an earlier version are left as they are.
- `audio_source.<ext>`: for a meeting made from a sound file the person added, Arvid's own copy of it; `<ext>` is its ending in small letters. The copy is there only until the transcript is written: Arvid then removes it, and the person's own file is never touched.
- `assist.txt`: the questions asked to Arvid Help and its answers.
- `assistant-notes.txt`: short notes an AI assistant (such as Claude or Codex) saved at the person's request through Arvid's plugin. Each starts with a line `HH:MM · <assistant> · <heading>` (with the day first, `YYYY-MM-DD HH:MM`, when it was saved in a meeting that was not running, and without the assistant when its program gave no name); entries are apart by one blank line. Arvid itself never writes it, and it stays on this computer.
- `arvid-account.json`: written only for a meeting on an Arvid account; it is not part of the meeting's own record and no writer of `meeting.json` reads it. For an added sound file it may also hold how far the file has come, and `soundGone: true` once Arvid has removed its copy of the sound.
- `storage-sync.json`: Arvid's own record of what it sent to a company's storage and when. For a meeting shared with the team it also holds `by` (`email`, and `name` when the sign-in gives one) and `where` (`account`, `container`, and `sentUnder`, the name the meeting was sent under). A reader can ignore it.
- `.thumbnails/`: small copies of the pictures for display. A reader can ignore it.

## meeting.json

`meeting.json` is a JSON object written with two-space indentation and a final newline. The keys below are listed in the order they are written. A key is left out when it has no value; Arvid never writes an empty text, a `null` or a default in its place. A reader should ignore every key it does not know. The language codes, here and in the file names, are two small letters, such as `en`; Norwegian is `no`.

- `schemaVersion` (number): always written, and always `2` today. How a reader treats it is under "The version rule" below.
- `name` (text): the meeting's name, as the person typed it. Written when it is not empty. It is the meeting's name now: it can be changed while the meeting runs and afterwards, on the meeting's page in Meetings, and a reader takes the name from here. The folder's name and the transcript's header keep the name from when they were written.
- `participants` (text): who was in the meeting, as typed. Written when it is not empty.
- `topic` (text): what the meeting was about, as typed. Written when it is not empty.
- `references` (text): references the person gave, as typed, possibly over several lines. Written when it is not empty.
- `startedAt` (text): when the meeting started, as an ISO 8601 time in UTC. Written for a live meeting.
- `dual` (true or false): whether two sides were recorded (your own microphone and the other side). Written for a live meeting.
- `yourLang` (text): the language code of your own side. Written when set.
- `theirLang` (text): the language code of the other side. Written when set.
- `endedAt` (text): when the meeting ended, as an ISO 8601 time in UTC. Written when the meeting is finished.
- `transcriptLost` (true): written only when transcription was lost and had not come back when the meeting ended (the server ended the meeting, or a side was still down when it was stopped). Arvid then keeps the voice files of that meeting.
- `durationSeconds` (number): how long the meeting lasted, in seconds. Written when the meeting is finished.
- `micMutedSeconds` (number): how many seconds the microphone was reported muted. `0` means it was tracked and was muted for under half a second; a missing key means the file comes from an Arvid that did not track it.
- `eventId` (text): the id the meeting has on the server it was shared with. Written when there is one.
- `micDevice` (text): the name of the microphone that was used. Written when known.
- `appVersion` (text): the version of Arvid that wrote the file, for example `0.1.7`. Written by every writer of this version; an older folder may lack it.
- `personId` (text): an old label that Arvid no longer writes. It may be present in a folder made long ago and means nothing today.
- `source` (text): `file-upload` for a meeting made from an audio file the person uploaded or added (for an added file the times in the folder are the meeting's own, `addedAt` is when it was added, and the transcript has no `YOU` or `THEM`), `ask` for a folder that holds only a question asked to Arvid Help. A live meeting has no `source`.
- `addedAt` (text): when an added sound file was made a meeting, as an ISO 8601 time in UTC. Written for an added file only.
- `languages` (list of texts): the language codes of what is spoken in an added file. Written for an added file when there is at least one.
- `soundFile` (text): the added sound file's own name, so a person can find their recording. Written for an added file only; it stays after Arvid has removed its copy.
- `visuals` (list): one record for each picture added during the meeting, left out when there are none. A record has `file` (the `photo_NN.<ext>` name), `takenAt` (ISO time), `source` (`paste`, `file`, `camera` or `screen`; `screen` is a screenshot taken with Arvid's Screenshot button or its key, and a camera picture has no original anywhere else), `kind` (`screenshot` for a screenshot, left out for a photo), `status` (`pending`, `described` or `failed`), and, for a `failed` one, `failure` (`unavailable` when nothing was set up to describe it, `failed` when a describer ran and did not succeed). From this version a record carries no `model`; a record written by an older Arvid may.
- `calendarEvent` (object): the calendar event the meeting was linked to when it started. It has `provider`, `id`, `title`, `start`, `end` (times in UTC), `conference` (`kind` and `url`, or `null`), `link` (or `null`), `organizer` (or `null`) and, only when the person chose to share them, `attendees`. A missing `attendees` means "not shared", never "nobody came".
- `recordedBy` (text): which build recorded the meeting, for example `arvid-open`. Only some builds write it.
- `owner`, `deviceId`, `visibility` and `madeWith`: described in the next section.

## Whose meeting it is, which computer, and what made it

These four keys come last, in this order. They are written together when Arvid starts a meeting, receives an upload or accepts a question for Arvid Help.

### `owner` (object)

Says whose meeting it is. Its `kind` is one of three values, and the kind decides which other keys it has. A key without a value is left out.

- `kind` `google`: a person who signed in with a Google account. `id` is `google:` followed by the account's permanent subject number; `email` is the address that was signed in; `company` is the Google Workspace domain the account belongs to.
- `kind` `microsoft`: a person who signed in with a Microsoft account. `id` is `microsoft:` followed by the tenant id and the object id, in lowercase; `email` is the address that was signed in; `company` is the tenant the person signed in to. For a guest in another company, it is the host company's tenant.
- `kind` `arvid-account`: a meeting on an Arvid account. `account` is the account's name, for example `a-fjordlys`, and `person` is the person's id on that account, for example `17`. It is there when the computer was connected to the account for that person, and left out otherwise. An Arvid account owner has no `id`, `email` or `company`.

`company` is never guessed. It is not taken from the email address. It is left out when the sign-in does not say, and for a Microsoft sign-in it is left out when the tenant is the one Microsoft documents for personal accounts, `9188040d-6c67-4c5b-b112-36a304b66dad`, because that tenant is not a company.

The owner is fixed when the meeting starts. If another person signs in during the meeting, the file keeps naming the person who started it. An owner read from a saved sign-in made before this version has no `id` or `company` until the person signs in again.

Example, a person signed in with a company's Google account:

```json
"owner": {
  "kind": "google",
  "id": "google:104700000000000000001",
  "email": "ola@fjordlys.example",
  "company": "fjordlys.example"
}
```

Example, a meeting on an Arvid account:

```json
"owner": { "kind": "arvid-account", "account": "a-fjordlys", "person": "17" }
```

### `deviceId` (text)

A random id made once for each computer and each Arvid edition, the first time a meeting needs it. It is a version 4 id in lowercase, for example `5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a`. It is kept in the app-data folder in `device-id.json` as `{"deviceId": "..."}`. It is made from randomness alone, so it says nothing about the computer or the person; it only lets a reader tell which meetings came from the same computer.

### `visibility` (text)

Either `team` or `private`. `team` means the owner shared the meeting with their team's storage; `private` means it stays with the owner. A reader takes nothing else as either.

### `madeWith` (object)

Says what made the transcript, the summary and the pictures. It can have `transcript`, `summary` and `pictures`; each one is left out when it does not apply. Each one is an object with a `service` and one more key:

- `service` `arvid-platform`: the Arvid platform made it. `profile` is the number of the profile the platform used, a whole number from 1. Nothing in the folder names a vendor or a model for the platform.
- `service` `google-vertex` or `azure`: the person's own company cloud made it. `model` is the name of the model used there.

`madeWith` is not written for an Arvid Help question, and the team build never writes it, for an upload or otherwise.

## Older folders

A folder written by an older Arvid lacks `owner`, `deviceId`, `visibility` and `madeWith`, and may lack `appVersion`. A reader takes a missing key as unknown. It does not fill in a default, and in particular it does not take a missing `visibility` to mean anything.

A `visuals` record written before this version may carry a `model`; a reader ignores it. The records written from this version never do.

## The version rule

`schemaVersion` covers the whole meeting folder. Readers read a `meeting.json` with no `schemaVersion`, or the whole number 1 or 2, as always, and ignore every key they do not know. A whole number above 2 (a plain JSON integer up to 18446744073709551615) means a newer Arvid saved the folder: Arvid's index does not read it, counts it as "couldn't be read" and tries it again on every scan. Any other value (a string, a number with a fraction or an exponent, 0, a negative number, a number too large for 64 bits, `true`, `null`, an array, an object) is a damaged details file: the meeting is listed by its folder name and its other files are read. An Arvid Help question (`source` `ask`) is skipped before its version is looked at.

The number is raised only when an older reader would misread the folder. A new optional key never raises it, which is why the four keys above did not.
