//! The search: the typed text, the word tier with its common-word rule, the Near matches for close spellings, and the
//! two settings. Everything is answered from the index; the typed text never reaches the full-text engine as syntax.

use std::collections::{HashMap, HashSet};

use rusqlite::types::Value as Sql;
use rusqlite::{params_from_iter, Connection, Row};
use serde_json::{json, Value};

use crate::list::{meeting_row, Filters, ParamError};

pub const DEFAULT_NEAR_SHARE: f64 = 0.5;
pub const NEAR_MIN_PIECES: usize = 2;
pub const NEAR_MAX: usize = 10;
pub const DEFAULT_COMMON_FLOOR: u64 = 2000;
pub const MAX_COMMON_FLOOR: u64 = 1_000_000_000;
pub const COMMON_SHARE: f64 = 0.05;
pub const HITS_PER_MEETING: usize = 3;
/// Around the matched words in a snippet; the screen turns them into its own highlight.
pub const MARK_START: char = '\u{2}';
pub const MARK_END: char = '\u{3}';

#[derive(Debug, Clone)]
pub struct SearchQuery {
    text: String,
    filters: Filters,
    by_date: bool,
    limit: usize,
    near_share: f64,
    common_floor: u64,
}

impl SearchQuery {
    pub fn from_params(p: &Value) -> Result<SearchQuery, ParamError> {
        let bad = |s: &str| ParamError(s.to_string());
        let o = p.as_object().ok_or_else(|| bad("params must be an object"))?;
        let mut q = SearchQuery {
            text: String::new(),
            filters: Filters::default(),
            by_date: false,
            limit: 20,
            near_share: DEFAULT_NEAR_SHARE,
            common_floor: DEFAULT_COMMON_FLOOR,
        };
        let mut has_text = false;
        for (key, v) in o {
            match key.as_str() {
                "q" => {
                    q.text = v.as_str().ok_or_else(|| bad("q must be a string"))?.to_string();
                    has_text = true;
                }
                "filters" => q.filters = Filters::from_value(v)?,
                "sort" => match v.as_str() {
                    Some("relevance") => q.by_date = false,
                    Some("date") => q.by_date = true,
                    _ => return Err(bad("sort must be relevance or date")),
                },
                "limit" => q.limit = v.as_u64().filter(|n| *n >= 1).ok_or_else(|| bad("limit must be a whole number of 1 or more"))?.min(100) as usize,
                "near_share" => {
                    if let Some(x) = v.as_f64().filter(|x| *x > 0.0 && *x <= 1.0) {
                        q.near_share = x;
                    }
                }
                "common_floor" => {
                    if let Some(n) = v.as_u64().filter(|n| *n <= MAX_COMMON_FLOOR) {
                        q.common_floor = n;
                    }
                }
                _ => return Err(bad("unknown parameter")),
            }
        }
        if has_text {
            Ok(q)
        } else {
            Err(bad("q is required"))
        }
    }

    pub fn near_share(&self) -> f64 {
        self.near_share
    }

    pub fn common_floor(&self) -> u64 {
        self.common_floor
    }
}

struct Term {
    text: String,
    phrase: bool,
}

fn push_term(out: &mut Vec<Term>, text: &mut String, phrase: bool) {
    let t = std::mem::take(text);
    if t.chars().any(char::is_alphanumeric) {
        out.push(Term { text: t.trim().to_string(), phrase });
    }
}

/// A `"` opens a phrase that runs to the next `"` or the end; outside phrases the text splits on whitespace.
fn terms(text: &str) -> Vec<Term> {
    let (mut out, mut cur, mut in_phrase) = (Vec::new(), String::new(), false);
    for c in text.chars() {
        if c == '"' {
            push_term(&mut out, &mut cur, in_phrase);
            in_phrase = !in_phrase;
        } else if !in_phrase && c.is_whitespace() {
            push_term(&mut out, &mut cur, false);
        } else {
            cur.push(c);
        }
    }
    push_term(&mut out, &mut cur, in_phrase);
    out
}

fn quoted(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

fn letters(s: &str) -> usize {
    s.chars().filter(|c| c.is_alphanumeric()).count()
}

/// The diacritics `remove_diacritics 1` takes off Latin letters, by base letter. `ø æ ß đ ł` have no decomposition.
const BASES: [(char, &str); 19] = [
    ('a', "àáâãäåāăąǎǟǡǻȁȃȧạảấầẩẫậắằẳẵặ"),
    ('c', "çćĉċč"),
    ('d', "ď"),
    ('e', "èéêëēĕėęěȅȇȩẹẻẽếềểễệ"),
    ('g', "ĝğġģǧǵ"),
    ('h', "ĥȟ"),
    ('i', "ìíîïĩīĭįǐȉȋịỉ"),
    ('j', "ĵǰ"),
    ('k', "ķǩ"),
    ('l', "ĺļľ"),
    ('n', "ñńņňǹ"),
    ('o', "òóôõöōŏőǒǫǭȍȏȫȭȯȱọỏốồổỗộớờởỡợơ"),
    ('r', "ŕŗřȑȓ"),
    ('s', "śŝşšșș"),
    ('t', "ţťț"),
    ('u', "ùúûüũūŭůűųǔǖǘǚǜȕȗụủứừửữựư"),
    ('w', "ŵ"),
    ('y', "ýÿŷȳỳỵỷỹ"),
    ('z', "źżž"),
];

/// Lower case, and the diacritics removed as the fuzzy table does for Latin letters.
pub fn fold(word: &str) -> String {
    let mut out = String::with_capacity(word.len());
    for c in word.chars().flat_map(char::to_lowercase) {
        if ('\u{300}'..='\u{36f}').contains(&c) {
            continue;
        }
        let base = if c.is_ascii() { None } else { BASES.iter().find(|(_, set)| set.contains(c)).map(|(b, _)| *b) };
        out.push(base.unwrap_or(c));
    }
    out
}

/// The distinct 3-letter pieces of the folded word, in order.
pub fn pieces(word: &str) -> Vec<String> {
    let chars: Vec<char> = fold(word).chars().collect();
    let mut out: Vec<String> = Vec::new();
    for w in chars.windows(3) {
        let piece: String = w.iter().collect();
        if !out.contains(&piece) {
            out.push(piece);
        }
    }
    out
}

const HIT: &str = "p.meeting_id, p.id, p.source, p.file, p.lang, p.line_start, p.line_end, p.at, p.speaker, p.photo, p.visual_kind, \
                   (SELECT f.size || '-' || f.mtime_ns FROM files f WHERE f.meeting_id = p.meeting_id AND f.name = p.file)";

/// The meeting and the hit (without a snippet) from a row that starts with `HIT`.
fn read_hit(r: &Row) -> rusqlite::Result<(String, Value)> {
    let hit = json!({
        "passage": r.get::<_, i64>(1)?, "source": r.get::<_, String>(2)?, "file": r.get::<_, String>(3)?,
        "lang": r.get::<_, Option<String>>(4)?, "line_start": r.get::<_, i64>(5)?, "line_end": r.get::<_, i64>(6)?,
        "at": r.get::<_, Option<String>>(7)?, "speaker": r.get::<_, Option<String>>(8)?, "photo": r.get::<_, Option<String>>(9)?,
        "visual_kind": r.get::<_, Option<String>>(10)?, "fp": r.get::<_, Option<String>>(11)?
    });
    Ok((r.get(0)?, hit))
}

fn word_hit(conn: &Connection, id: i64, expr: &str) -> rusqlite::Result<Value> {
    let sql = format!(
        "SELECT {HIT}, snippet(passages_word, -1, '{MARK_START}', '{MARK_END}', '…', 24) FROM passages_word \
         JOIN passages p ON p.id = passages_word.rowid WHERE passages_word MATCH ?1 AND p.id = ?2"
    );
    conn.query_row(&sql, rusqlite::params![expr, id], |r| {
        let (_, mut hit) = read_hit(r)?;
        hit["snippet"] = json!(r.get::<_, String>(12)?);
        Ok(hit)
    })
}

/// The word tier's passages in rank order: passage, meeting, the meeting's date.
fn word_rows(conn: &Connection, expr: &str, clause: &str, values: &[Sql]) -> rusqlite::Result<Vec<(i64, String, i64)>> {
    let sql = format!(
        "SELECT p.id, p.meeting_id, m.date_ms, bm25(passages_word, 10.0, 1.0) AS score FROM passages_word \
         JOIN passages p ON p.id = passages_word.rowid JOIN meetings m ON m.id = p.meeting_id \
         WHERE passages_word MATCH ? AND {clause} ORDER BY score, p.id"
    );
    let mut all = vec![Sql::Text(expr.to_string())];
    all.extend_from_slice(values);
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(all.iter()), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    rows.collect()
}

/// The words (letters and digits) of a text as byte ranges.
fn word_ranges(text: &str) -> Vec<(usize, usize)> {
    let (mut out, mut start) = (Vec::new(), None);
    for (i, c) in text.char_indices() {
        match (c.is_alphanumeric(), start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                out.push((s, i));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        out.push((s, text.len()));
    }
    out
}

struct Candidate {
    share: f64,
    score: f64,
    text: String,
    range: (usize, usize),
}

fn near_matches(conn: &Connection, words: &[String], min_share: f64, clause: &str, values: &[Sql], skip: &HashSet<i64>) -> rusqlite::Result<Vec<Value>> {
    let mut best: HashMap<i64, Candidate> = HashMap::new();
    for word in words {
        let wanted = pieces(word);
        let expr = wanted.iter().map(|p| quoted(p)).collect::<Vec<_>>().join(" OR ");
        let sql = format!(
            "SELECT p.id, bm25(passages_fuzzy), COALESCE(p.title, p.body, '') FROM passages_fuzzy \
             JOIN passages p ON p.id = passages_fuzzy.rowid JOIN meetings m ON m.id = p.meeting_id \
             WHERE passages_fuzzy MATCH ? AND {clause}"
        );
        let mut all = vec![Sql::Text(expr)];
        all.extend_from_slice(values);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(all.iter()), |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?, r.get::<_, String>(2)?)))?;
        for row in rows {
            let (id, score, text) = row?;
            if skip.contains(&id) {
                continue;
            }
            let mut top: Option<(usize, (usize, usize))> = None;
            for (a, b) in word_ranges(&text) {
                let have = pieces(&text[a..b]);
                let shared = wanted.iter().filter(|p| have.contains(p)).count();
                if top.map_or(true, |(n, _)| shared > n) {
                    top = Some((shared, (a, b)));
                }
            }
            let Some((shared, range)) = top else { continue };
            let share = shared as f64 / wanted.len() as f64;
            if shared < NEAR_MIN_PIECES || share < min_share {
                continue;
            }
            let better = best.get(&id).map_or(true, |c| share > c.share || (share == c.share && score < c.score));
            if better {
                best.insert(id, Candidate { share, score, text, range });
            }
        }
    }
    let mut ranked: Vec<(i64, Candidate)> = best.into_iter().collect();
    ranked.sort_by(|a, b| b.1.share.total_cmp(&a.1.share).then(a.1.score.total_cmp(&b.1.score)).then(a.0.cmp(&b.0)));
    let mut out = Vec::new();
    for (id, c) in ranked.into_iter().take(NEAR_MAX) {
        let sql = format!("SELECT {HIT} FROM passages p WHERE p.id = ?1");
        let (meeting, mut hit) = conn.query_row(&sql, [id], read_hit)?;
        let (a, b) = c.range;
        hit["snippet"] = json!(format!("{}{MARK_START}{}{MARK_END}{}", &c.text[..a], &c.text[a..b], &c.text[b..]));
        out.push(json!({ "meeting": meeting_row(conn, &meeting)?, "passage": hit, "share": c.share }));
    }
    Ok(out)
}

/// The words of the query the common-word rule drops: only on an index above the floor and a query of more than one
/// word or phrase; a word found as a whole term in more than `COMMON_SHARE` of all passages; never every term.
fn common_words(conn: &Connection, all: &[Term], total: u64) -> rusqlite::Result<Vec<bool>> {
    let mut flags = vec![false; all.len()];
    for (i, t) in all.iter().enumerate().filter(|(_, t)| !t.phrase) {
        let n: i64 = conn.query_row("SELECT count(*) FROM passages_word WHERE passages_word MATCH ?1", [quoted(&t.text)], |r| r.get(0))?;
        flags[i] = n as f64 > COMMON_SHARE * total as f64;
    }
    if flags.iter().all(|f| *f) {
        flags.fill(false);
    }
    Ok(flags)
}

pub fn search(conn: &Connection, q: &SearchQuery) -> rusqlite::Result<Value> {
    let total = conn.query_row("SELECT count(*) FROM passages", [], |r| r.get::<_, i64>(0))? as u64;
    let common_rule = total > q.common_floor;
    let all = terms(&q.text);
    let flags = if common_rule && all.len() > 1 { common_words(conn, &all, total)? } else { vec![false; all.len()] };
    let dropped: Vec<&str> = all.iter().zip(&flags).filter(|(_, f)| **f).map(|(t, _)| t.text.as_str()).collect();
    let last_kept = all.len().checked_sub(1).filter(|i| !flags[*i]);
    let mut parts: Vec<String> = Vec::new();
    for (i, t) in all.iter().enumerate().filter(|(i, _)| !flags[*i]) {
        let prefix = !t.phrase && Some(i) == last_kept && letters(&t.text) >= 2;
        parts.push(if prefix { format!("{} *", quoted(&t.text)) } else { quoted(&t.text) });
    }
    let expr = parts.join(" OR ");
    let (clause, values) = q.filters.clause();
    let rows = if parts.is_empty() { Vec::new() } else { word_rows(conn, &expr, &clause, &values)? };

    let mut groups: Vec<(String, i64, Vec<i64>)> = Vec::new();
    let mut at: HashMap<&str, usize> = HashMap::new();
    for (id, meeting, date) in &rows {
        let i = *at.entry(meeting.as_str()).or_insert_with(|| {
            groups.push((meeting.clone(), *date, Vec::new()));
            groups.len() - 1
        });
        groups[i].2.push(*id);
    }
    if q.by_date {
        groups.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    }
    let mut shown = Vec::new();
    for (meeting, _, ids) in groups.iter().take(q.limit) {
        let passages = ids.iter().take(HITS_PER_MEETING).map(|id| word_hit(conn, *id, &expr)).collect::<Result<Vec<_>, _>>()?;
        shown.push(json!({ "meeting": meeting_row(conn, meeting)?, "passages": passages, "more": ids.len().saturating_sub(HITS_PER_MEETING) }));
    }

    let mut query_words: Vec<String> = Vec::new();
    for (t, _) in all.iter().zip(&flags).filter(|(t, f)| !t.phrase && !**f) {
        for part in t.text.split(|c: char| !c.is_alphanumeric()).filter(|s| fold(s).chars().count() >= 4) {
            if !query_words.iter().any(|w| w == part) {
                query_words.push(part.to_string());
            }
        }
    }
    let hit_ids: HashSet<i64> = rows.iter().map(|r| r.0).collect();
    let near = near_matches(conn, &query_words, q.near_share, &clause, &values, &hit_ids)?;
    Ok(json!({
        "hits": shown, "hit_count": rows.len(), "meeting_count": groups.len(), "near": near, "dropped": dropped,
        "common_rule": common_rule, "settings": { "near_share": q.near_share, "common_floor": q.common_floor }
    }))
}
