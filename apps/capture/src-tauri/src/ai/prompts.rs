//! The words sent to the model, vendor-neutral. The two summary prompts and the describe prompt are the server's
//! defaults, so a summary or a photo description reads the same whichever way it was made; the user messages
//! are assembled the way the server assembles them. A change to a default there is a change here, on purpose. The
//! people rules of the photo and screenshot prompts live in the index helper's `picture_rules` files, which the
//! meetings tool sends with a picture.

use super::{DescribeKind, DescribeRequest, SummaryLine, SummaryRequest};

const fn has_cr(b: &[u8]) -> bool {
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\r' {
            return true;
        }
        i += 1;
    }
    false
}
// A CRLF checkout would change the prompt bytes that the meeting server's digest checks.
const _: () = assert!(
    !has_cr(include_bytes!("../../../index-helper/src/picture_rules/photo.txt"))
        && !has_cr(include_bytes!("../../../index-helper/src/picture_rules/screenshot.txt")),
    "a picture rule file holds a carriage return"
);

/// The server's default for the source-language summary, system message. `{source_lang_name}` is the language.
const SUMMARY_SYSTEM: &str = concat!(
    "You are writing the summary of a recorded meeting that has just ended. The summary MUST ",
    "be written in {source_lang_name}, the language of the meeting, even where some lines are ",
    "in another language.\n\n",
    "Below is the raw transcript, in chunks as they were spoken. It comes from automatic ",
    "speech recognition: expect misheard words, broken sentences and filler. It can also pick ",
    "up audio that is not part of the meeting, such as a video or a broadcast playing nearby; ",
    "leave that out, or mention it in a few words if it fills much of the recording.\n\n",
    "When the lines carry no YOU/THEM labels, they all come from one microphone: it may be one ",
    "person (notes, dictation, thinking aloud) or several people in the same room. Do not ",
    "assume which, and do not assume an audience.\n\n",
    "LENGTH follows the content. There is no word target; never pad.\n",
    "- Little or no real content (a sound check, a test, a few words or greetings only): one ",
    "or two sentences that say plainly that it was a short recording with little content, and ",
    "what little was said.\n",
    "- A short conversation: a few sentences.\n",
    "- A longer meeting: as many short paragraphs as the topics need, separated by a blank ",
    "line.\n\n",
    "WHAT TO COVER: what was discussed, roughly in the order it came up (group related ",
    "material across timestamps when it reads better); what was decided; who will do what, and ",
    "by when if it was said; and questions left open.\n\n",
    "OUTPUT RULES:\n",
    "- Plain text in {source_lang_name}, no markdown (no #, no **, no numbering).\n",
    "- Past tense.\n",
    "- Preserve named entities (people, companies, products, places) and coined terms ",
    "verbatim, in the form they were spoken.\n",
    "- Don't invent. Never add a speaker, an audience, organisers, a venue, a purpose or an ",
    "outcome that the transcript does not show. Where the transcript is unclear, leave it out ",
    "or say it was unclear; do not guess what was meant.\n",
    "- Write about the meeting, not about the transcript.\n\n",
    "AFTER THE PROSE, add up to three short lists, in this order, each only when it has at ",
    "least one item:\n",
    "- Decisions: only what the meeting explicitly agreed or settled. An idea, a suggestion, a ",
    "wish or a \"maybe\" is not a decision; when in doubt, leave it out.\n",
    "- Action items: only tasks someone took on or was given, each as \"who: what\", with when ",
    "if it was said.\n",
    "- Open questions: questions raised and left unanswered.\n",
    "Label each list in {source_lang_name} with a short label ending with a colon (in English: ",
    "\"Decisions:\", \"Action items:\", \"Open questions:\"). The labels are part of the summary: write ",
    "them in {source_lang_name} too, and use the English words only when the summary is in English. ",
    "Start each item with \"- \". Put exactly one blank line before each label. Leave out a list that would be empty, and add no lists ",
    "at all for a recording with little content."
);

/// The server's default note for a two-party meeting. It rides in the user message, ahead of the transcript.
const DUAL_NOTE: &str = concat!(
    "This is a TWO-PARTY meeting, a call. Each transcript line below is labeled YOU (the Arvid ",
    "user, from the microphone) or THEM (the other end of the call, from the computer's audio; ",
    "THEM can be more than one person). Write ONE summary of the conversation as a whole, not ",
    "one section per side, but say which side made a point, asked a question, decided ",
    "something or took a task where it adds clarity. Refer to the YOU side as \"you\" (the ",
    "summary is read by that person). Refer to the THEM side by name when the transcript makes ",
    "the name clear, otherwise as \"the other side\", or by role when the transcript makes the ",
    "role clear. Never write the labels YOU or THEM in the summary.\n\n"
);

/// The server's default for the photo description, system message. `{lang_name}` is the language.
pub(crate) const DESCRIBE_SYSTEM: &str = concat!(
    "THE SUBJECT is the thing being shown — the object, product, sample,\n",
    "document, page, screen, slide, diagram, chart, drawing or whiteboard the\n",
    "photograph was taken OF. Describe it and nothing else. A photograph taken\n",
    "during a meeting is usually someone holding something up to the camera\n",
    "or pointing the camera at it: the thing is the subject,\n",
    "the person holding it is not.\n\n",
    "Priority, in order:\n",
    "1. Text, numbers and markings ON the subject — transcribe them exactly\n",
    "   as written, in quotation marks, in their original language. Titles,\n",
    "   headings, labels, figures, dates, prices, names of makers, brands and\n",
    "   models, and part or reference numbers are the most valuable thing you\n",
    "   can record. When there is more text than fits, transcribe the title,\n",
    "   the headings and the key lines, and say that there is more.\n",
    "2. What the subject is and what it shows. For a document, slide, screen,\n",
    "   diagram or chart: its kind and its structure — the sections, what is\n",
    "   connected to what and in which direction, what the axes, columns or\n",
    "   arrows say. For a physical object: the kind of object; its form, and\n",
    "   its standard or form factor where evident from its shape; material and\n",
    "   finish; the features someone discussing it would want (connectors,\n",
    "   controls, mounting, packaging); and its condition (new, used, damaged,\n",
    "   modified). Give size only when something in frame fixes it (a ruler,\n",
    "   a hand, a known object) — otherwise say relative size or nothing.\n",
    "   Keep standard designations and product names as written, untranslated.\n",
    "   Say 'appears to be' for anything inferred from shape rather than read.\n",
    "3. Only if it bears on the subject: what it is resting on, connected to\n",
    "   or being compared with.\n\n",
    "Rules:\n",
    "- ",
    include_str!("../../../index-helper/src/picture_rules/photo.txt"),
    "\n",
    "- Background is not the subject. Rooms, furniture, ceilings, lighting\n",
    "  and any writing on walls, signs or whiteboards BEHIND the subject are\n",
    "  incidental — omit them unless the recent transcript shows they are\n",
    "  what is being discussed.\n",
    "- Do not guess at what is not visible. If the image is unclear, or the\n",
    "  text on it cannot be read, say exactly that. If no such subject is\n",
    "  discernible, say only that.\n",
    "- Use the recent transcript only to resolve what the image is about (a\n",
    "  product name, a reference number, what a diagram is of);\n",
    "  never repeat or summarise it.\n",
    "- One paragraph of plain prose. No lists, no markdown, no preamble.\n",
    "- Write in {lang_name}."
);

/// The server's default for reading a screenshot, system message. `{lang_name}` is the language. The same text is the
/// meeting server's default, pinned by one digest on both sides.
pub(crate) const EXTRACT_SYSTEM: &str = concat!(
    "THE SCREENSHOT is an area of a computer screen that the user selected\n",
    "during a meeting because of what is written or shown on it. Read it; do not\n",
    "only describe it. Answer in three parts, in this order:\n\n",
    "1. One short sentence in {lang_name} that names what the screenshot shows:\n",
    "   an email, a spreadsheet, a slide, a web page, a chat, a document, a\n",
    "   form, a chart or another screen. Name the most specific kind: a table\n",
    "   of figures is a spreadsheet and a drawn graph is a chart, also when\n",
    "   both are on one page; \"document\" is only for running text. This\n",
    "   sentence is the whole first line, and part 2 starts on the very next\n",
    "   line.\n",
    "2. Then transcribe every legible piece of text exactly as written, in its\n",
    "   original language, in reading order, one line per line. Write a table\n",
    "   as one line per row with \" | \" between the cells: every row, none\n",
    "   skipped and none added. Use \" | \" only between the cells of a table;\n",
    "   a chart's labels go one per line. If a table runs past the edge of the\n",
    "   screenshot, say so. Copy numbers, dates, prices, names and codes\n",
    "   exactly, the labels and numbers on a chart included. A drawn icon or\n",
    "   symbol (a warning sign, a tick, an arrow, a flag) is not text: never\n",
    "   write it in part 2, not as a character and not in words; part 3 names\n",
    "   it. Typed characters such as currency and percent signs are text.\n",
    "3. Then one empty line, the only empty line in the whole answer, and one\n",
    "   paragraph of two to four sentences in {lang_name}, on one line, about\n",
    "   what is shown but is not text: a chart's kind and its trend (what\n",
    "   rises, falls or stands out, as the chart shows it), highlighted or\n",
    "   coloured cells, rows or words and what the colour marks, icons and\n",
    "   symbols, the layout, and what stands out most. Do not repeat the text\n",
    "   of part 2. If nothing but plain text is shown, part 3 is one to three\n",
    "   sentences that say so and may name the layout; never invent a colour,\n",
    "   an icon or a chart.\n\n",
    "Rules:\n",
    "- Leave out the screen's own furniture (menus, toolbars, tabs, the dock,\n",
    "  notification badges) unless that is what the screenshot is of.\n",
    "- ",
    include_str!("../../../index-helper/src/picture_rules/screenshot.txt"),
    "\n",
    "- Do not guess at what cannot be read: say which part cannot be read.\n",
    "- If there is little or no text, leave out part 2: the first line, then\n",
    "  part 3 describes what the screenshot shows.\n",
    "- Plain text only. No markdown, no headings, no part numbers or labels,\n",
    "  no preamble, no commentary.\n\n",
    "Example of the expected form (the form only; never copy its words):\n",
    "A spreadsheet of prices by product.\n",
    "Product | Q3 | Q4\n",
    "Basic | 420 | 450\n\n",
    "The Q4 column is highlighted in yellow and is the highest in every row. The Basic row is in bold."
);

/// (system, user) for the summary of a finished meeting.
pub(crate) fn summary(req: &SummaryRequest) -> (String, String) {
    let system = SUMMARY_SYSTEM.replace("{source_lang_name}", &req.lang_name);
    let topic = req.topic.as_deref().map(str::trim).filter(|t| !t.is_empty());
    let topic_line = topic.map(|t| format!("Event context: {t}\n\n")).unwrap_or_default();
    // As on the server: each line is stripped and a blank one dropped; the meeting is two-party when any line left is "them".
    let lines: Vec<&SummaryLine> = req.lines.iter().filter(|l| !l.text.trim().is_empty()).collect();
    let dual = lines.iter().any(|l| l.speaker.as_deref() == Some("them"));
    let note = if dual { DUAL_NOTE } else { "" };
    let chunks: Vec<String> = lines
        .iter()
        .map(|l| {
            let text = l.text.trim();
            let text = if dual { format!("{}: {}", if l.speaker.as_deref() == Some("them") { "THEM" } else { "YOU" }, text) } else { text.to_string() };
            format!("--- {} ---\n{}", l.ts, text)
        })
        .collect();
    let user = format!("{topic_line}{note}Transcript in chronological order:\n\n{}\n\nWrite the retrospective summary in {}:", chunks.join("\n\n"), req.lang_name);
    (system, user)
}

/// (system, user text) for a photo or a screenshot; the image itself goes beside the text.
pub(crate) fn describe(req: &DescribeRequest) -> (String, String) {
    let screenshot = req.kind == DescribeKind::Screenshot;
    let system = if screenshot { EXTRACT_SYSTEM } else { DESCRIBE_SYSTEM }.replace("{lang_name}", &req.lang_name);
    let mut lines: Vec<String> = vec![];
    if let Some(n) = req.name.as_deref().filter(|s| !s.is_empty()) {
        lines.push(format!("Meeting: {n}"));
    }
    if let Some(t) = req.topic.as_deref().filter(|s| !s.is_empty()) {
        lines.push(format!("Topic: {t}"));
    }
    if req.transcript_tail.is_empty() {
        lines.push("No transcript context is available.".into());
    } else {
        lines.push("Recent transcript, oldest first:".into());
        lines.extend(req.transcript_tail.iter().map(|t| format!("- {t}")));
    }
    lines.push(if screenshot { "Read the attached screenshot." } else { "Describe the attached image." }.into());
    (system, lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(ts: &str, text: &str, speaker: Option<&str>) -> SummaryLine {
        SummaryLine { ts: ts.into(), text: text.into(), speaker: speaker.map(Into::into) }
    }

    /// `dual`: the other side spoke. The meeting is two-party when any line is "them", as on the server.
    fn summary_req(dual: bool, topic: Option<&str>) -> SummaryRequest {
        SummaryRequest {
            lines: vec![line("10:00:01", "Hei og velkommen.", Some("you")), line("10:00:09", "Takk.", Some(if dual { "them" } else { "you" }))],
            lang_name: "Norwegian".into(),
            topic: topic.map(Into::into),
        }
    }

    #[test]
    fn a_single_speaker_summary_message_is_assembled_the_way_the_server_does() {
        let (system, user) = summary(&summary_req(false, None));
        assert!(system.starts_with("You are writing the summary of a recorded meeting that has just ended. The summary MUST be written in Norwegian, the language of the meeting, "), "{system}");
        assert!(system.contains("- Plain text in Norwegian, no markdown (no #, no **, no numbering).\n"));
        assert!(system.contains("Label each list in Norwegian with a short label ending with a colon"), "{system}");
        assert!(!system.contains("300-500") && system.contains("There is no word target"), "no word target: {system}");
        assert!(system.contains("- Don't invent. Never add a speaker, an audience,"), "{system}");
        assert!(system.contains("When the lines carry no YOU/THEM labels, they all come from one microphone"), "{system}");
        assert!(!system.contains('{') && !system.contains('}'), "every placeholder is filled: {system}");
        assert!(!system.contains("TWO-PARTY"), "the note is not in the system prompt");
        assert_eq!(
            user,
            "Transcript in chronological order:\n\n--- 10:00:01 ---\nHei og velkommen.\n\n--- 10:00:09 ---\nTakk.\n\nWrite the retrospective summary in Norwegian:"
        );
    }

    /// The meeting server's default and this text are one text, and the server's own test pins the same digest: a change
    /// here is a change there. The second digest is the text as a Norwegian meeting sends it.
    #[test]
    fn the_summary_instructions_are_the_servers_letter_for_letter() {
        use sha2::{Digest, Sha256};
        let hex = |text: &str| Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect::<String>();
        let labels = "\"Open questions:\"). The labels are part of the summary: write them in {source_lang_name} too, and use the English words only when the summary is in English. Start each item with \"- \". Put exactly one blank line";
        assert!(SUMMARY_SYSTEM.contains(labels), "{SUMMARY_SYSTEM}");
        assert_eq!(SUMMARY_SYSTEM.chars().count(), 2757);
        assert_eq!(hex(SUMMARY_SYSTEM), "bbe1c5aa47ae9aa226332cc7e5197ba7c7eddb0967b914ef005d73d4dac02a2f");
        assert_eq!(hex(&summary(&summary_req(false, None)).0), "fc4848299f58c71b7e925e93f298019c2ca7da498a533e7fb9daa82b24a00028");
    }

    #[test]
    fn a_two_party_summary_labels_the_lines_and_leads_with_the_note_and_the_topic() {
        let (system_single, _) = summary(&summary_req(false, None));
        let (system, user) = summary(&summary_req(true, Some("Budget call")));
        assert_eq!(system, system_single, "the note rides in the user message; the system prompt is the same");
        assert!(user.starts_with("Event context: Budget call\n\nThis is a TWO-PARTY meeting, a call. Each transcript line below is labeled YOU (the Arvid user, from the microphone) or THEM (the other end of the call"), "{user}");
        assert!(user.contains("Refer to the YOU side as \"you\" (the summary is read by that person)."), "{user}");
        assert!(user.contains("Never write the labels YOU or THEM in the summary.\n\nTranscript in chronological order:\n\n--- 10:00:01 ---\nYOU: Hei og velkommen.\n\n--- 10:00:09 ---\nTHEM: Takk.\n\nWrite the retrospective summary in Norwegian:"), "{user}");
    }

    #[test]
    fn a_meeting_is_two_party_only_when_a_line_is_them_and_blank_lines_do_not_count() {
        let mut r = summary_req(false, None);
        r.lines = vec![line("t1", "Hello", Some("you")), line("t2", "  ", Some("them"))];
        assert!(!summary(&r).1.contains("TWO-PARTY"), "a blank them line is dropped, so nobody else spoke");
        r.lines.push(line("t3", "  Hi  ", Some("them")));
        let user = summary(&r).1;
        assert!(user.contains("TWO-PARTY") && user.contains("--- t1 ---\nYOU: Hello\n\n--- t3 ---\nTHEM: Hi\n\n"), "{user}");
    }

    #[test]
    fn a_blank_topic_is_no_topic() {
        let (_, user) = summary(&summary_req(false, Some("  ")));
        assert!(user.starts_with("Transcript in chronological order"), "{user}");
    }

    #[test]
    fn a_line_without_a_speaker_in_a_two_party_meeting_reads_as_you() {
        let mut r = summary_req(true, None);
        r.lines = vec![line("t", "Hello", None), line("u", "Hi", Some("them"))];
        assert!(summary(&r).1.contains("--- t ---\nYOU: Hello"));
    }

    fn describe_req(name: Option<&str>, topic: Option<&str>, tail: &[&str]) -> DescribeRequest {
        DescribeRequest {
            image_base64: "AAAA".into(),
            mime: "image/jpeg".into(),
            lang_name: "Norwegian".into(),
            name: name.map(Into::into),
            topic: topic.map(Into::into),
            transcript_tail: tail.iter().map(|s| s.to_string()).collect(),
            kind: crate::ai::DescribeKind::Photo,
        }
    }

    #[test]
    fn the_describe_prompt_is_the_servers_with_the_language_filled_in() {
        let (system, _) = describe(&describe_req(None, None, &[]));
        assert!(system.starts_with("THE SUBJECT is the thing being shown — the object, product, sample,\ndocument, page, screen, slide, diagram, chart, drawing or whiteboard the\n"));
        assert!(system.contains("- People are never described.") && system.contains("transcribe the title,\n   the headings and the key lines"));
        assert!(system.ends_with("- Write in Norwegian."), "{system}");
        assert!(!system.contains('{') && !system.contains('}'));
    }

    #[test]
    fn the_describe_user_text_carries_the_meeting_the_topic_and_the_transcript_tail() {
        let (_, user) = describe(&describe_req(Some("Lamp review"), Some("LED drivers"), &["we need the part number", "it is the 12 V one"]));
        assert_eq!(
            user,
            "Meeting: Lamp review\nTopic: LED drivers\nRecent transcript, oldest first:\n- we need the part number\n- it is the 12 V one\nDescribe the attached image."
        );
        let (_, bare) = describe(&describe_req(None, None, &[]));
        assert_eq!(bare, "No transcript context is available.\nDescribe the attached image.");
    }

    /// The prompts say "the server's default"; the repo's name stays out of the code.
    #[test]
    fn the_prompts_are_not_tied_to_the_server_by_name() {
        let src = include_str!("prompts.rs");
        assert!(!src.contains(&["arvid", "-dialogue"].concat()));
    }
}
