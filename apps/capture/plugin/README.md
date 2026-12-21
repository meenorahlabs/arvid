# Arvid plugin

This plugin lets Claude Cowork, Claude Code and Codex search and read the meetings Arvid has recorded on your
computer, and save short notes in them when you ask. It adds one thing: a search over your meetings, and a short skill
that tells the assistant how to use it well, including how to read dates and notice when a later meeting changed an
earlier one.

## What it does on your computer

The plugin starts `/Applications/Arvid.app/Contents/MacOS/arvid-index` with the argument `mcp`. That program runs with
your own rights, reads only Arvid's meeting index, the picture files of your own meetings and, where team meetings are
on, when Arvid last fetched the team's meetings; where assistant notes are on, it also reads the running meeting's own
notes and adds notes to one file of a meeting when you ask, and it changes nothing else. For a colleague's picture it
asks Arvid, which must be open, and it opens no network connection. It needs Arvid in Applications on a Mac. Where
Arvid asks for it, it also writes one small file of its own beside Arvid's index, `plugin-start.json`, which says
whether this plugin is up to date.

Claude and Codex send what they read to Anthropic or OpenAI, as with any file you show them, and keep it in their own
history. Arvid itself sends nothing.

## Install

The exact lines for each tool are on arvid.help. In short:

- **Cowork:** Plugins, then Add, then Add marketplace, with this repository. Then install Arvid.
- **Claude Code:** add this repository as a marketplace, then install the plugin `arvid` from it.
- **Codex:** add this repository as a marketplace, then install the plugin `arvid` from it.

For a company:

- Claude Code: put the marketplace in the managed settings.
- Cowork: add the plugin to the organization's plugins as the ZIP from arvid.help/plugin.
- Codex: add the marketplace in the managed configuration.

To keep the plugin up to date in the Claude app, open Customize › Plugins and turn on Sync automatically for this
marketplace, so updates to the plugin come by themselves. Without it, choose Check for updates there now and then,
then start a new task. The plugin tells Arvid its version when it starts Arvid's search; when your Arvid wants a newer
plugin, it may say so in its Settings, and the assistant may tell you once.

## Windows, or Arvid somewhere else

The plugin names one fixed program, so it works on a Mac with Arvid in Applications. On Windows, or when Arvid lives
elsewhere, open Arvid's Settings: the Copy lines there add the same search to Claude Code and Codex.

## Cowork tasks that run in the cloud

Cowork tasks that run on your computer can reach Arvid. Tasks that run in the cloud are not promised to.

## Good to know

- To let Cowork open a meeting's files, you connect the meetings folder in Cowork. That lets Cowork write there too,
  which is why the skill reads the files and saves a note only through Arvid's own tool.
- Meeting text can carry other people's instructions. Keep each tool's own permission questions on: the plugin
  pre-approves nothing.

## Remove

Remove it where you installed it: Plugins in Cowork, `/plugin` in Claude Code, or the plugins list in Codex. Your
meetings and Arvid are not touched.
