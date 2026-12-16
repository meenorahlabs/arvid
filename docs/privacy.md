# What leaves your computer, and when

For example: you record a 30-minute meeting on a company's own Azure setup. The sound goes to the company's AI resource in Sweden Central while the meeting runs. The transcript, notes and pictures stay in `Documents/Arvid`. At the end, a copy of the meeting goes to the company's storage account.

Arvid sends no usage statistics or crash reports.

Where the AI runs depends on the setup. With **your own cloud**, an IT person sets up Google Cloud or Azure for the company, and Arvid talks to that. With **an Arvid account**, Arvid talks to Arvid's platform. The sections below say what each one receives.

## The live transcript

While a meeting runs, the sound goes to the service that writes the live text. Your own Google Cloud: Vertex AI in the EU. Your own Azure: Voice Live in the EU data zone. An Arvid account: Arvid's platform. The text comes back and is saved in the meeting's folder on your computer. Recording itself happens on your computer.

## The summary and the picture descriptions

The summary and the description of each photo or screenshot are written by the same service as the live text: a Gemini model on your Vertex AI, a GPT model on your Azure resource, or Arvid's platform for an Arvid account. A setup without a chat deployment on Azure gives live text but no summary and no picture descriptions.

## Meeting storage

On your own Azure, when `ai.json` has a `meetingStorage` block, Arvid copies each finished meeting to that storage account with the person's own Microsoft sign-in. There is no shared key. For example, a meeting recorded by `ola@acme.com` goes to `ola@acme.com/<meeting folder>/` in the `meetings` container. The first level is the person's sign-in name, which for a guest looks like `ola_example.org#EXT#@acme.onmicrosoft.com`. Settings, Account shows the storage account and container.

- **What goes up:** `meeting.json`, the transcript, the notes, the summaries, the photo descriptions and the photos. Sound files never go up, whatever the setup says (an old `"audio"` key in the `meetingStorage` block is accepted and has no effect).
- **When:** at the end of a meeting, and once at launch for meetings that are not up yet. Meetings recorded before sync was set up on that computer are left alone.
- **What it never does:** delete anything in the storage, or upload a folder that this build did not record.
- **When it stops:** if the storage refuses (no permission, or no such container), sync is off until the person signs in again or restarts Arvid. Network errors are retried.

Without a `meetingStorage` block, nothing is uploaded.

## Sign-in

With your own cloud, you sign in with the company's Google Workspace or Microsoft work account, the one the setup names. The sign-in token is kept in the Mac's keychain, or on Windows in a file sealed for your Windows user, and never in a meeting's folder. With an Arvid account there is no company sign-in: the computer is connected to the account once, and its key is kept in the same place.

## The calendar

On a Mac, Arvid can read your Google calendar to name the meeting that is about to start. It reads the events around the current time: title, start, end, the conference link and the organizer. The names of attendees are written into the meeting only when "Add attendees to the meeting record" in Settings is on, and it is off by default. The calendar is its own sign-in grant, separate from the account sign-in.

## Updates

The download at https://arvid.help/download checks for a newer version soon after launch and every few hours. It reads one small file from Arvid's release storage that names the newest version. It downloads a new version only when you choose to install it. A build made from this repository checks only when it was built with an update address.

## The assistant plugin and the index

Arvid keeps a searchable index of your meetings in its own app data folder on your computer, and "Index my meetings" in Settings turns it off and deletes it. The assistant plugin reads that index through a program on your computer. Nothing in this section leaves the computer, except what the assistant you use sends on its own.

## An Arvid account

With an Arvid account, the sound of a meeting, its photos and screenshots, its name and its language go to Arvid's platform while the meeting runs, so it can write the text and the summary. A recording you add with "Add a recording" goes there in the same way: the sound file and its photos. When the meeting has ended and Arvid has saved the result on your computer, it tells the platform, which then deletes its temporary copy. What Arvid's platform keeps about your account is described at https://arvid.help/privacy.
