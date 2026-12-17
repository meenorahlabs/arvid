//! Cutting a meeting's text files into passages that carry the file's own line numbers.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// The most words a transcript or translation passage takes from further lines.
pub const PASSAGE_WORDS: usize = 60;
/// The most words a summary passage takes from further lines of one paragraph.
pub const SUMMARY_WORDS: usize = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Title,
    Transcript,
    Notes,
    Visual,
    Summary,
    Translation,
    Assistant,
}

/// The file in a meeting folder that holds the notes an assistant saved there at the person's request.
pub const ASSISTANT_NOTES_FILE: &str = "assistant-notes.txt";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Passage {
    pub file: String,
    pub source: Source,
    pub lang: Option<String>,
    pub line_start: u32,
    pub line_end: u32,
    pub at: Option<String>,
    pub speaker: Option<String>,
    pub photo: Option<String>,
    pub visual_kind: Option<String>,
    pub title: Option<String>,
    pub body: Option<String>,
    pub text_sha: String,
}

impl Passage {
    /// The title for a title passage, else the body.
    pub fn text(&self) -> &str {
        self.title.as_deref().or(self.body.as_deref()).unwrap_or("")
    }
}

/// SHA-256 of the text's bytes as 64 lower-case hex characters.
pub fn sha(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Every line of a text, the last one too when no line break follows it (a final line break ends the last line and
/// starts no empty one), each without a final `\r`, the first without a leading byte-order mark. Line `n` is index
/// `n - 1`.
pub fn lines(text: &str) -> Vec<&str> {
    let body = text.strip_prefix('\u{feff}').unwrap_or(text);
    if body.is_empty() {
        return Vec::new();
    }
    let body = body.strip_suffix('\n').unwrap_or(body);
    body.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

/// What a file name is read as: its source and language, or `None` for a file that is never read.
pub fn file_kind(name: &str) -> Option<(Source, Option<String>)> {
    match name {
        ASSISTANT_NOTES_FILE => return Some((Source::Assistant, None)),
        "transcript.txt" => return Some((Source::Transcript, None)),
        "notes.txt" => return Some((Source::Notes, None)),
        "visual.txt" => return Some((Source::Visual, None)),
        _ => {}
    }
    let (source, rest) = if let Some(r) = name.strip_prefix("summary_") {
        (Source::Summary, r)
    } else if let Some(r) = name.strip_prefix("translated_") {
        (Source::Translation, r)
    } else {
        return None;
    };
    let lang = rest.strip_suffix(".txt")?;
    let ok = (1..=16).contains(&lang.len()) && lang.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    ok.then(|| (source, Some(lang.to_string())))
}

/// A leading `[HH:MM:SS] `: the stamp and the rest of the line.
fn stamp(line: &str) -> (Option<&str>, &str) {
    let b = line.as_bytes();
    let digits = [1, 2, 4, 5, 7, 8];
    if b.len() >= 11
        && b[0] == b'['
        && b[3] == b':'
        && b[6] == b':'
        && b[9] == b']'
        && b[10] == b' '
        && digits.iter().all(|&i| b[i].is_ascii_digit())
    {
        (Some(&line[1..9]), &line[11..])
    } else {
        (None, line)
    }
}

fn strip_src(s: &str) -> &str {
    match s.strip_prefix("[src ").and_then(|_| s.find("] ")) {
        Some(p) => &s[p + 2..],
        None => s,
    }
}

/// How many leading lines are the transcript's header block: the `# …` lines and the 40-dash line after them.
fn header_len(all: &[&str]) -> usize {
    let n = all.iter().take_while(|l| l.starts_with('#')).count();
    let dashes = all.get(n).is_some_and(|l| l.len() == 40 && l.bytes().all(|b| b == b'-'));
    if n > 0 && dashes {
        n + 1
    } else {
        n
    }
}

/// The values of a transcript's header lines (after `# Meeting: ` and the like).
pub fn header_values(text: &str) -> Vec<String> {
    let all = lines(text);
    all.iter()
        .take_while(|l| l.starts_with('#'))
        .map(|l| l.split_once(": ").map_or(l.trim_start_matches('#'), |(_, v)| v).trim().to_string())
        .collect()
}

/// The meeting's one title passage: the names, trimmed, empty ones and repeats left out, joined with line breaks.
pub fn title(parts: &[String]) -> Passage {
    let mut seen: Vec<&str> = Vec::new();
    for p in parts {
        let t = p.trim();
        if !t.is_empty() && !seen.contains(&t) {
            seen.push(t);
        }
    }
    let title = seen.join("\n");
    Passage {
        file: String::new(),
        source: Source::Title,
        lang: None,
        line_start: 0,
        line_end: 0,
        at: None,
        speaker: None,
        photo: None,
        visual_kind: None,
        text_sha: sha(&title),
        title: Some(title),
        body: None,
    }
}

struct Cur {
    start: u32,
    end: u32,
    at: Option<String>,
    speaker: Option<&'static str>,
    words: usize,
    texts: Vec<String>,
}

#[allow(clippy::too_many_arguments)]
fn passage(
    file: &str,
    source: Source,
    lang: Option<&str>,
    (start, end): (u32, u32),
    at: Option<&str>,
    speaker: Option<&str>,
    photo: Option<String>,
    visual_kind: Option<String>,
    body: String,
) -> Passage {
    Passage {
        file: file.to_string(),
        source,
        lang: lang.map(str::to_string),
        line_start: start,
        line_end: end,
        at: at.map(str::to_string),
        speaker: speaker.map(str::to_string),
        photo,
        visual_kind,
        text_sha: sha(&body),
        title: None,
        body: Some(body),
    }
}

/// An assistant-notes file: one passage per entry, the lines up to a blank line, kept as they are.
fn cut_entries(file: &str, source: Source, lang: Option<&str>, all: &[&str]) -> Vec<Passage> {
    let mut out = Vec::new();
    let mut start = 0;
    for end in 0..=all.len() {
        if end == all.len() || all[end].trim().is_empty() {
            if end > start {
                out.push(passage(file, source, lang, (start as u32 + 1, end as u32), None, None, None, None, all[start..end].join("\n")));
            }
            start = end + 1;
        }
    }
    out
}

/// Cuts one file's text into passages. `kinds` maps a photo file name to its `visuals[]` kind.
pub fn cut(file: &str, source: Source, lang: Option<&str>, text: &str, kinds: &HashMap<String, String>) -> Vec<Passage> {
    let all = lines(text);
    if source == Source::Assistant {
        return cut_entries(file, source, lang, &all);
    }
    let skip = if source == Source::Transcript { header_len(&all) } else { 0 };
    let limit = if source == Source::Summary { SUMMARY_WORDS } else { PASSAGE_WORDS };
    let mut out = Vec::new();
    let mut cur: Option<Cur> = None;
    let flush = |cur: &mut Option<Cur>, out: &mut Vec<Passage>| {
        if let Some(c) = cur.take() {
            out.push(passage(file, source, lang, (c.start, c.end), c.at.as_deref(), c.speaker, None, None, c.texts.join("\n")));
        }
    };
    for (i, raw) in all.iter().enumerate().skip(skip) {
        let n = (i + 1) as u32;
        if raw.trim().is_empty() {
            if source == Source::Summary {
                flush(&mut cur, &mut out);
            }
            continue;
        }
        let (at, rest) = if source == Source::Summary { (None, *raw) } else { stamp(raw) };
        match source {
            Source::Notes => {
                let body = rest.trim();
                if !body.is_empty() {
                    out.push(passage(file, source, lang, (n, n), at, None, None, None, body.to_string()));
                }
            }
            Source::Visual => {
                let (photo, body) = match rest.split_once(": ") {
                    Some((p, b)) => (Some(p.trim().to_string()), b),
                    None => (None, rest),
                };
                let kind = photo.as_ref().map(|p| kinds.get(p).cloned().unwrap_or_else(|| "photo".to_string()));
                out.push(passage(file, source, lang, (n, n), at, None, photo, kind, body.trim().replace(" ¶ ", "\n")));
            }
            _ => {
                let mut rest = strip_src(rest);
                let mut speaker = None;
                for (tag, who) in [("YOU: ", "you"), ("THEM: ", "them")] {
                    if let Some(r) = rest.strip_prefix(tag) {
                        rest = r;
                        speaker = (source == Source::Transcript).then_some(who);
                    }
                }
                let body = strip_src(rest).trim();
                if body.is_empty() {
                    continue;
                }
                let words = body.split_whitespace().count();
                if cur.as_ref().is_some_and(|c| c.speaker != speaker || c.words + words > limit) {
                    flush(&mut cur, &mut out);
                }
                let c = cur.get_or_insert_with(|| Cur {
                    start: n,
                    end: n,
                    at: at.map(str::to_string),
                    speaker,
                    words: 0,
                    texts: Vec::new(),
                });
                c.end = n;
                c.words += words;
                c.texts.push(body.to_string());
            }
        }
    }
    flush(&mut cur, &mut out);
    out
}
