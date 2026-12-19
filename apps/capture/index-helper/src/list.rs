//! The meetings list, the meeting page's two reads, and the filters the search shares. Everything here answers from
//! the index; no file or folder is opened.

use rusqlite::types::Value as Sql;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

use crate::passages;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParamError(pub String);

fn bad(reason: &str) -> ParamError {
    ParamError(reason.to_string())
}

pub const LIST_LIMIT_DEFAULT: u32 = 100;
pub const LIST_LIMIT_MAX: u32 = 500;

/// Whose meetings a list or a search holds: the person's own, the team's, or both. A missing filter is `Mine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Whose {
    #[default]
    Mine,
    Team,
    All,
}

/// The filters of the list and of the search; every one is optional.
#[derive(Debug, Clone, Default)]
pub struct Filters {
    whose: Whose,
    from: Option<i64>,
    to: Option<i64>,
    min_length: Option<i64>,
    max_length: Option<i64>,
    person: Option<String>,
    has_photos: Option<bool>,
    has_screenshots: Option<bool>,
    kind: Option<String>,
}

fn int(v: &Value) -> Result<i64, ParamError> {
    v.as_i64().ok_or_else(|| bad("a filter that takes a number was given something else"))
}

fn flag(v: &Value) -> Result<bool, ParamError> {
    v.as_bool().ok_or_else(|| bad("a filter that takes true or false was given something else"))
}

impl Filters {
    pub fn from_value(v: &Value) -> Result<Filters, ParamError> {
        let o = v.as_object().ok_or_else(|| bad("filters must be an object"))?;
        let mut f = Filters::default();
        for (key, x) in o {
            match key.as_str() {
                "from" => f.from = Some(int(x)?),
                "to" => f.to = Some(int(x)?),
                "min_length" => f.min_length = Some(int(x)?),
                "max_length" => f.max_length = Some(int(x)?),
                "person" => f.person = Some(x.as_str().ok_or_else(|| bad("person must be a string"))?.to_lowercase()),
                "has_photos" => f.has_photos = Some(flag(x)?),
                "has_screenshots" => f.has_screenshots = Some(flag(x)?),
                "kind" => match x.as_str() {
                    Some(k @ ("live" | "upload" | "link")) => f.kind = Some(k.to_string()),
                    _ => return Err(bad("kind must be live, upload or link")),
                },
                "whose" => {
                    f.whose = match x.as_str() {
                        Some("mine") => Whose::Mine,
                        Some("team") => Whose::Team,
                        Some("all") => Whose::All,
                        _ => return Err(bad("whose must be mine, team or all")),
                    }
                }
                _ => return Err(bad("unknown filter")),
            }
        }
        Ok(f)
    }

    /// An SQL condition over the `meetings` table as `m`, with its positional values, in the order they appear.
    pub fn clause(&self) -> (String, Vec<Sql>) {
        let mut conditions: Vec<String> = Vec::new();
        let mut values = Vec::new();
        let mut number = |sql: &str, n: Option<i64>, conditions: &mut Vec<String>| {
            if let Some(n) = n {
                conditions.push(sql.to_string());
                values.push(Sql::Integer(n));
            }
        };
        number("m.date_ms >= ?", self.from, &mut conditions);
        number("m.date_ms < ?", self.to, &mut conditions);
        number("m.length_s >= ?", self.min_length, &mut conditions);
        number("m.length_s <= ?", self.max_length, &mut conditions);
        for (column, wanted) in [("m.photos", self.has_photos), ("m.screenshots", self.has_screenshots)] {
            match wanted {
                Some(true) => conditions.push(format!("{column} > 0")),
                Some(false) => conditions.push(format!("{column} = 0")),
                None => {}
            }
        }
        if let Some(person) = &self.person {
            conditions.push("EXISTS (SELECT 1 FROM people pe WHERE pe.meeting_id = m.id AND substr(pe.key, 1, ?) = ?)".to_string());
            values.push(Sql::Integer(person.chars().count() as i64));
            values.push(Sql::Text(person.clone()));
        }
        if let Some(kind) = &self.kind {
            conditions.push("m.kind = ?".to_string());
            values.push(Sql::Text(kind.clone()));
        }
        match self.whose {
            Whose::Mine => conditions.push("m.mine = 1".to_string()),
            Whose::Team => conditions.push("m.mine = 0".to_string()),
            Whose::All => {}
        }
        if conditions.is_empty() {
            conditions.push("1 = 1".to_string());
        }
        (conditions.join(" AND "), values)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sort {
    Date,
    Length,
    Images,
}

#[derive(Debug, Clone)]
pub struct ListQuery {
    sort: Sort,
    desc: bool,
    filters: Filters,
    limit: u32,
    offset: i64,
}

impl ListQuery {
    pub fn from_params(p: &Value) -> Result<ListQuery, ParamError> {
        let mut q = ListQuery { sort: Sort::Date, desc: true, filters: Filters::default(), limit: LIST_LIMIT_DEFAULT, offset: 0 };
        if p.is_null() {
            return Ok(q);
        }
        let o = p.as_object().ok_or_else(|| bad("params must be an object"))?;
        for (key, v) in o {
            match (key.as_str(), v.as_str()) {
                ("sort", Some("date")) => q.sort = Sort::Date,
                ("sort", Some("length")) => q.sort = Sort::Length,
                ("sort", Some("images")) => q.sort = Sort::Images,
                ("order", Some("desc")) => q.desc = true,
                ("order", Some("asc")) => q.desc = false,
                ("filters", _) => q.filters = Filters::from_value(v)?,
                ("limit", _) => {
                    let n = v.as_u64().filter(|n| *n >= 1).ok_or_else(|| bad("limit must be a whole number of 1 or more"))?;
                    q.limit = n.min(u64::from(LIST_LIMIT_MAX)) as u32;
                }
                ("offset", _) => {
                    let n = v.as_u64().ok_or_else(|| bad("offset must be a whole number of 0 or more"))?;
                    q.offset = i64::try_from(n).unwrap_or(i64::MAX);
                }
                _ => return Err(bad("unknown or mistyped parameter")),
            }
        }
        Ok(q)
    }
}

/// One meeting as the list and every hit show it.
pub fn meeting_row(conn: &Connection, id: &str) -> rusqlite::Result<Value> {
    let sql = "SELECT title, date_ms, date_source, length_s, ended, kind, account, photos, screenshots, meta_ok, topic, mine, recorded_by, recorded_by_name FROM meetings WHERE id = ?1";
    let mut row = conn.query_row(sql, [id], |r| {
        Ok(json!({
            "id": id, "title": r.get::<_, String>(0)?, "date": r.get::<_, i64>(1)?, "date_source": r.get::<_, String>(2)?,
            "length_s": r.get::<_, Option<i64>>(3)?, "ended": r.get::<_, bool>(4)?, "kind": r.get::<_, String>(5)?,
            "account": r.get::<_, bool>(6)?, "photos": r.get::<_, i64>(7)?, "screenshots": r.get::<_, i64>(8)?,
            "meta_ok": r.get::<_, bool>(9)?, "topic": r.get::<_, Option<String>>(10)?,
            "mine": r.get::<_, bool>(11)?, "recorded_by": r.get::<_, Option<String>>(12)?,
            "recorded_by_name": r.get::<_, Option<String>>(13)?
        }))
    })?;
    let mut stmt = conn.prepare("SELECT name FROM people WHERE meeting_id = ?1 ORDER BY pos")?;
    let people = stmt.query_map([id], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    row["people"] = json!(people);
    Ok(row)
}

pub fn list_meetings(conn: &Connection, q: &ListQuery) -> rusqlite::Result<Value> {
    let (clause, values) = q.filters.clause();
    let total: i64 = conn.query_row(&format!("SELECT count(*) FROM meetings m WHERE {clause}"), params_from_iter(values.iter()), |r| r.get(0))?;
    let dir = if q.desc { "DESC" } else { "ASC" };
    let order = match q.sort {
        Sort::Date => format!("m.date_ms {dir}, m.id"),
        Sort::Length => format!("(m.length_s IS NULL), m.length_s {dir}, m.date_ms DESC, m.id"),
        Sort::Images => format!("(m.photos + m.screenshots) {dir}, m.date_ms DESC, m.id"),
    };
    let mut all = values;
    all.push(Sql::Integer(i64::from(q.limit)));
    all.push(Sql::Integer(q.offset));
    let mut stmt = conn.prepare(&format!("SELECT m.id FROM meetings m WHERE {clause} ORDER BY {order} LIMIT ? OFFSET ?"))?;
    let ids = stmt.query_map(params_from_iter(all.iter()), |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    let meetings = ids.iter().map(|id| meeting_row(conn, id)).collect::<Result<Vec<_>, _>>()?;
    Ok(json!({ "meetings": meetings, "total": total }))
}

pub fn get_meeting(conn: &Connection, id: &str) -> rusqlite::Result<Option<Value>> {
    let found = conn
        .query_row("SELECT topic, refs, dual FROM meetings WHERE id = ?1", [id], |r| {
            Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, bool>(2)?))
        })
        .optional()?;
    let Some((topic, references, dual)) = found else { return Ok(None) };
    let mut stmt = conn.prepare("SELECT name, role FROM people WHERE meeting_id = ?1 ORDER BY pos")?;
    let people = stmt
        .query_map([id], |r| Ok(json!({ "name": r.get::<_, String>(0)?, "role": r.get::<_, String>(1)? })))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut stmt = conn.prepare("SELECT name, size || '-' || mtime_ns FROM files WHERE meeting_id = ?1 ORDER BY name")?;
    let named = stmt.query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
    let files: Vec<Value> = named
        .into_iter()
        .filter_map(|(name, fp)| {
            let (source, lang) = passages::file_kind(&name)?;
            Some(json!({ "name": name, "source": source, "lang": lang, "fp": fp }))
        })
        .collect();
    Ok(Some(json!({
        "meeting": meeting_row(conn, id)?, "topic": topic, "references": references, "dual": dual, "people": people, "files": files
    })))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadError {
    NotFound,
    InvalidParams(String),
}

fn text_param(o: &Map<String, Value>, key: &str) -> Result<String, ReadError> {
    match o.get(key).and_then(Value::as_str) {
        Some(s) => Ok(s.to_string()),
        None => Err(ReadError::InvalidParams(format!("{key} must be a string"))),
    }
}

fn line_param(o: &Map<String, Value>, key: &str) -> Result<Option<u64>, ReadError> {
    match o.get(key) {
        None => Ok(None),
        Some(v) => match v.as_u64() {
            Some(n) if n >= 1 => Ok(Some(n)),
            _ => Err(ReadError::InvalidParams(format!("{key} must be a whole number of 1 or more"))),
        },
    }
}

/// The lines of one indexed file, from the text the last scan stored (nothing on disk is opened). The budget is the
/// JSON length of the `lines` array as sent: its two brackets, every line, and a comma before each line but the first.
/// A database error reads as no such file.
pub fn read_lines(conn: &Connection, p: &Value, budget: usize) -> Result<Value, ReadError> {
    let o = p.as_object().ok_or_else(|| ReadError::InvalidParams("params must be an object".to_string()))?;
    let (id, file) = (text_param(o, "id")?, text_param(o, "file")?);
    let from = line_param(o, "from")?.unwrap_or(1);
    let to = line_param(o, "to")?;
    if to.is_some_and(|t| t < from) {
        return Err(ReadError::InvalidParams("to must not be before from".to_string()));
    }
    let sql = "SELECT text, size || '-' || mtime_ns FROM files WHERE meeting_id = ?1 AND name = ?2";
    let row = conn.query_row(sql, [&id, &file], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).optional();
    let Ok(Some((text, fp))) = row else { return Err(ReadError::NotFound) };
    let all = passages::lines(&text);
    let total = all.len() as u64;
    let last = to.unwrap_or(total).min(total);
    let (mut sent, mut used, mut truncated) = (Vec::new(), 2usize, false);
    let mut n = from;
    while n <= last {
        let line = all[(n - 1) as usize];
        let comma = usize::from(!sent.is_empty());
        let size = comma + serde_json::to_string(line).map_or(0, |s| s.len());
        if used + size > budget {
            truncated = true;
            break;
        }
        used += size;
        sent.push(line);
        n += 1;
    }
    Ok(json!({ "file": file, "from": from, "to": from - 1 + sent.len() as u64, "total": total, "lines": sent, "fp": fp, "truncated": truncated }))
}
