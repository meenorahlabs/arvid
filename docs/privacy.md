# What leaves your computer, and when

For example: you record a 30-minute meeting on a company's own Azure setup. The sound goes to the company's AI resource in Sweden Central while the meeting runs. The transcript, notes and pictures stay in `Documents/Arvid`. At the end, a copy of the meeting goes to the company's storage account.

Arvid sends no usage statistics or crash reports.

Where the AI runs depends on the setup. With **your own cloud**, an IT person sets up Google Cloud or Azure for the company, and Arvid talks to that. With **an Arvid account**, Arvid talks to Arvid's platform. The sections below say what each one receives.

## The live transcript

While a meeting runs, the sound goes to the service that writes the live text. Your own Google Cloud: Vertex AI in the EU. Your own Azure: Voice Live in the EU data zone. An Arvid account: Arvid's platform. The text comes back and is saved in the meeting's folder on your computer. Recording itself happens on your computer.

## The summary and the picture descriptions

The summary and the description of each photo or screenshot are written by the same service as the live text: a Gemini model on your Vertex AI, a GPT model on your Azure resource, or Arvid's platform for an Arvid account. A setup without a chat deployment on Azure gives live text but no summary and no picture descriptions.

## Team meetings

With team meetings connected, a finished meeting marked Team is copied to the company's storage under the person's team sign-in name, for example `kari@example.com/<meeting folder>/`, with its record file last. A meeting marked Private stays on the computer, and sound files never leave it. With team meetings off or not connected, nothing leaves the computer. The `meetingStorage` block in `ai.json` has no effect.

- **Who chooses:** the person who made the meeting. The line beside Start, the meeting-detected card and the meeting's own page each show whether it is Team or Private, and a new meeting starts as the company's team file says.
- **Make private:** Arvid makes the meeting Private on the computer at once and deletes its folder from the storage, at once or when Arvid next reaches the storage: at its next start or at the end of the next meeting.
- **What cannot be called back:** what colleagues already read or copied with other tools, a colleague's backup, and the storage's own copy of a deleted file, which the company keeps for 30 days and which any member can restore with other tools. Arvid deletes such a folder again at its next pass while the meeting is Private on this computer.
- **Who sent it:** the record file in a shared folder says who sent it (`by`). Any member of the storage could write that, so it is a label, not a proof.
- **Colleagues' meetings on this computer:** while team meetings are connected and "Index my meetings" is on, Arvid copies the text of colleagues' Team meetings (the transcript, notes, summaries, the words that describe the pictures, and the meeting's record) from the company's storage into its own app data folder on this computer, so the assistant plugin can search them. Their sound is never copied and their pictures are not copied in bulk: a photo is fetched when the meeting's page is opened or an assistant asks for it, into a small folder of at most 200 MB beside the copied meetings, which is left out of Time Machine on a Mac and removed with them. Arvid checks every file against the record file before it keeps it, and keeps at most 5,000 meetings and 2 GB. On a Mac this folder is left out of Time Machine. It is removed when team meetings are turned off, when "Index my meetings" is turned off, on Disconnect, and when the company's storage no longer lets the account in. A meeting a colleague made private leaves this computer the next time Arvid fetches, within about five minutes while Arvid is open; a computer that stays closed keeps its copy until Arvid opens again. A copy another program made of that folder, such as a backup of the whole disk, is not reached.

## Sign-in

With your own cloud, you sign in with the company's Google Workspace or Microsoft work account, the one the setup names. The sign-in token is kept in the Mac's keychain, or on Windows in a file sealed for your Windows user, and never in a meeting's folder. With an Arvid account there is no company sign-in: the computer is connected to the account once, and its key is kept in the same place.

## The calendar

On a Mac, Arvid can read your Google calendar to name the meeting that is about to start. It reads the events around the current time: title, start, end, the conference link and the organizer. The names of attendees are written into the meeting only when "Add attendees to the meeting record" in Settings is on, and it is off by default. The calendar is its own sign-in grant, separate from the account sign-in.

## Updates

The download at https://arvid.help/download checks for a newer version soon after launch and every few hours. It reads one small file from Arvid's release storage that names the newest version. It downloads a new version only when you choose to install it. A build made from this repository checks only when it was built with an update address.

## The assistant plugin and the index

Arvid keeps a searchable index of your meetings in its own app data folder on your computer, and "Index my meetings" in Settings turns it off and deletes it. The assistant plugin reads that index through a program on your computer. Nothing in this section leaves the computer, except what the assistant you use sends on its own.

With team meetings connected, the index also holds the colleagues' Team meetings Arvid copied to this computer, so the assistant you use can read them too. It sees who each was recorded by, as the company's storage names them (a label any member of the storage could write, not a proof), and when Arvid last fetched the team's meetings. While Arvid is open, the assistant can ask Arvid for one of a colleague's pictures at a time; with Arvid closed it gets their descriptions only. On a Mac the index's folder is then left out of Time Machine as well, like the folder of the copied meetings, so both are left out. When the copy is removed, the index is made again from your own meetings, and a single meeting that leaves takes its words out of the index's files with it. A copy another program made of the index's folder, such as a backup of the whole disk, is not reached.

## An Arvid account

With an Arvid account, the sound of a meeting, its photos and screenshots, its name and its language go to Arvid's platform while the meeting runs, so it can write the text and the summary. A recording you add with "Add a recording" goes there in the same way: the sound file and its photos. When the meeting has ended and Arvid has saved the result on your computer, it tells the platform, which then deletes its temporary copy. What Arvid's platform keeps about your account is described at https://arvid.help/privacy.
