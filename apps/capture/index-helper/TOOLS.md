# Arvid's meeting tools

Tools version 1.

`arvid-index mcp` lets an AI assistant read the meetings Arvid keeps on this computer, and nothing else. A plugin
starts `/Applications/Arvid.app/Contents/MacOS/arvid-index` with the argument `mcp`. It runs with the person's own
rights, reads only Arvid's meeting index and the picture files of a meeting, and changes nothing anywhere. It speaks
MCP on its standard input and output, in both protocol eras: the older one that starts with `initialize` (2025-11-25
and earlier) and the newer one (2026-07-28) that names its version in each request.

Two command forms start it:

- `arvid-index mcp` finds Arvid's index by itself: `~/Library/Application Support/com.meenorah.arvid.open/index/meetings.sqlite`
  on a Mac, `%LOCALAPPDATA%\com.meenorah.arvid.open\index\meetings.sqlite` on Windows.
- `arvid-index mcp --index <absolute path ending in meetings.sqlite>` reads that index instead.

The index is opened read only for each call and closed before the answer is sent. The summaries' language comes from
the environment variables `LC_ALL`, `LC_MESSAGES` or `LANG`. A door started by the Claude desktop app (Cowork) gets
none of them, so there the summaries come English first.

Every meeting in every answer carries its local date and time as `YYYY-MM-DD HH:MM`. The tools are read only and
send no more than 20,000 bytes of text per answer: lists and pictures are cut at a whole item and lines at a whole line, so a single meeting, picture or line that is alone longer than 20,000 bytes comes whole.

`list_meetings`, `search_meetings` and `get_meeting` also carry `unreadable_meetings`: how many meeting folders Arvid couldn't read the last time it looked. Those meetings are missing from the answers, or are there as Arvid last read them. Arvid's Meetings screen names them and says why.

## `list_meetings`

Lists meetings, newest first unless `order` says otherwise. Both days of `from` and `to` are included. A meeting
titled "capture" was recorded without a name; its `topic`, when it has one, says what it was about. A meeting row
carries `topic` only when the meeting has one, at most its first 300 characters; `get_meeting` has the whole topic.
A transcript may start with a header line holding the name the meeting had when it was written; `title` is the name now.

Inputs: `from`, `to`, `person`, `kind`, `has_photos`, `has_screenshots`, `order`, `limit`, `cursor`

Answer fields: `index_updated`, `events_folder`, `unreadable_meetings`, `total`, `meetings`, `next_cursor`, `cut`, `meeting_id`, `title`, `date`, `length_min`, `topic`, `kind`, `people`, `photos`, `screenshots`

## `search_meetings`

Searches the words of transcripts, notes, summaries, translations, picture descriptions and the meeting's own details
(name, topic, people). A hit names the file, its line numbers and, in a transcript, its time; matched words are marked
with `**`. A meeting titled "capture" was recorded without a name; its `topic`, when it has one, says what it was
about. A meeting row, and a close spelling's, carries `topic` only when the meeting has one, at most its first 300
characters; `get_meeting` has the whole topic.

Inputs: `query`, `from`, `to`, `person`, `kind`, `order`, `limit`

Answer fields: `index_updated`, `events_folder`, `unreadable_meetings`, `meetings`, `meeting_id`, `title`, `topic`, `date`, `length_min`, `people`, `hits`, `source`, `file`, `lines`, `at`, `speaker`, `text`, `more_hits`, `close_spellings`, `hit`, `meetings_with_hits`, `dropped_words`, `cut`

## `get_meeting`

Gets one meeting: its details, the files `read_meeting` can read, its pictures and its summaries.

Inputs: `meeting_id`

Answer fields: `index_updated`, `unreadable_meetings`, `meeting_id`, `title`, `date`, `length_min`, `ended`, `kind`, `topic`, `references`, `people`, `name`, `role`, `folder`, `files`, `source`, `lang`, `pictures`, `file`, `description`, `bytes`, `photos`, `screenshots`, `summaries`, `text`, `summaries_cut`, `cut`

## `read_meeting`

Reads numbered lines of one file of a meeting, at most 400 per call.

Inputs: `meeting_id`, `file`, `from_line`, `to_line`

Answer fields: `meeting_id`, `title`, `date`, `file`, `from_line`, `to_line`, `total_lines`, `lines`, `next_from_line`

## `get_picture`

Sends one picture of a meeting as an image. A JPEG or PNG picture over 1 MiB is sent as its smaller copy, which Arvid
keeps in the meeting folder's `.thumbnails` folder: a JPEG at most 1600 pixels on its long side, sent when it is at
most 1 MiB and not older than the picture. The answer then has `preview: true`, the picture's own `path` and `bytes`,
and the copy's size in `preview_bytes`; open the picture from its path when more detail is needed. A larger picture
without a usable copy, or one of another format than JPEG, PNG, GIF or WebP, comes back as its path.

Every answer that succeeds ends with a second text block after the JSON one, holding Arvid's rule for describing meeting
photos or, for a screenshot, meeting screenshots: the same words Arvid's own descriptions are made with. The server's
`instructions` carry the photo rule too. The rules are the files in `src/picture_rules/`.

Inputs: `meeting_id`, `file`

Answer fields: `meeting_id`, `title`, `date`, `file`, `kind`, `description`, `bytes`, `mime_type`, `path`, `reason`, `message`, `preview`, `preview_bytes`

## Tool errors

Every answer has one text block holding the JSON, except a successful `get_picture`, which has the rule block after it.
A tool that cannot answer returns a result with `isError` true and one text block holding `{"error": <code>,
"message": <sentence>}`. These are the codes:

- `no_index`: Arvid has not built its meeting index on this computer, or this Arvid keeps it elsewhere. Open Arvid once, or use the line in Arvid's Settings.
- `index_older`: Arvid's index is from an older Arvid. Open Arvid once so it updates the index.
- `index_newer`: Arvid was updated after this session started. Start a new session.
- `not_arvid_index`: This file is not Arvid's meeting index. Open Arvid once, or use the line in Arvid's Settings.
- `index_busy`: Arvid is updating its index. Ask again in a moment.
- `index_damaged`: Arvid's index could not be read. Open Arvid; it repairs the index by itself.
- `not_found`: the meeting, file or picture does not exist; the sentence says which and how to find it.
- `invalid_arguments`: an argument is missing, of the wrong type or out of range; the sentence names the argument first.
- `picture_unreadable`: the picture could not be opened from the meeting's folder; the sentence ends with its path.

## Protocol errors

A request the door cannot serve is a JSON-RPC error, never a tool result:

- -32700 `parse_error`: the line is not JSON.
- -32600 `invalid_request`: the line is not a JSON-RPC 2.0 request; also `request_too_large` for a line over 64 KiB.
- -32601 `unknown_method`: any method but `initialize`, `ping`, `tools/list`, `tools/call` and `server/discover`.
- -32602 `invalid_params`: bad parameters, an unknown tool, or a modern request without its client capabilities.
- -32022 `unsupported_version`: a modern version the door does not serve; `data.supported` lists the ones it does.

Notifications (requests without an `id`) are never answered. The door writes only protocol lines on its standard
output, and on its standard error only counts and codes: never meeting text, a title, a word searched, a person, an id,
a file name or a path.
