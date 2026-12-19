//! The program's arguments: `--events <absolute folder>` and `--index <absolute …/meetings.sqlite>`, each exactly
//! once, in either order, and optionally the pair `--logs <absolute folder>` and `--arvid-version <version>` (both or
//! neither; the folder not inside `--events`), and optionally `--team <absolute folder>` (the team area, once; not
//! `--events`, not inside it and not holding it). Nothing else is accepted, and no path is checked for existence or
//! touched here.

use std::ffi::OsString;
use std::path::PathBuf;

/// The two folders the helper works over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Args {
    pub events: PathBuf,
    pub index: PathBuf,
    /// Where the kept log goes and the Arvid version its lines carry; `None` for the old start, which keeps no log.
    pub log: Option<LogTo>,
    /// The team area Arvid fetched, read as a second root of meeting folders; `None` without `--team`.
    pub team: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogTo {
    pub folder: PathBuf,
    pub version: String,
}

/// The door's one option: the index to read, when not the one in Arvid's app data folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpArgs {
    pub index: Option<PathBuf>,
}

/// What the program was asked to be: AIDX's helper over two folders, or the read only door.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mode {
    Serve(Args),
    Mcp(McpArgs),
    /// `check <folder>`: read a folder of meeting folders once and say what was found.
    Check(PathBuf),
}

/// Reads the arguments after the program name. A first item exactly `mcp` is the door: then nothing, or exactly
/// `--index <absolute …/meetings.sqlite>`; anything else after it is `None`. A first item exactly `check` is the check:
/// then exactly one argument, not empty and not starting with `-`; anything else is `None`. Otherwise `parse`. No path is
/// checked for existence or touched.
pub fn parse_mode<I: IntoIterator<Item = OsString>>(args: I) -> Option<Mode> {
    let items: Vec<OsString> = args.into_iter().collect();
    if items.first().is_some_and(|a| a == "mcp") {
        return match &items[1..] {
            [] => Some(Mode::Mcp(McpArgs { index: None })),
            [flag, path] if flag == "--index" => {
                let index = PathBuf::from(path);
                (index.is_absolute() && index.file_name()? == "meetings.sqlite").then_some(Mode::Mcp(McpArgs { index: Some(index) }))
            }
            _ => None,
        };
    }
    if items.first().is_some_and(|a| a == "check") {
        return match &items[1..] {
            [folder] if !folder.is_empty() && !folder.to_string_lossy().starts_with('-') => Some(Mode::Check(PathBuf::from(folder))),
            _ => None,
        };
    }
    parse(items).map(Mode::Serve)
}

/// Reads the arguments after the program name. `None` for anything but the two options, each once, both paths
/// absolute and the index file named `meetings.sqlite` (byte for byte), plus the optional log pair and the optional
/// `--team` pair.
pub fn parse<I: IntoIterator<Item = OsString>>(args: I) -> Option<Args> {
    let items: Vec<OsString> = args.into_iter().collect();
    if !matches!(items.len(), 4 | 6 | 8 | 10) {
        return None;
    }
    let mut events: Option<PathBuf> = None;
    let mut index: Option<PathBuf> = None;
    let mut logs: Option<PathBuf> = None;
    let mut version: Option<PathBuf> = None;
    let mut team: Option<PathBuf> = None;
    for pair in items.chunks(2) {
        let slot = match pair[0].to_str()? {
            "--events" => &mut events,
            "--index" => &mut index,
            "--logs" => &mut logs,
            "--arvid-version" => &mut version,
            "--team" => &mut team,
            _ => return None,
        };
        if slot.is_some() {
            return None;
        }
        *slot = Some(PathBuf::from(&pair[1]));
    }
    let (events, index) = (events?, index?);
    if !events.is_absolute() || !index.is_absolute() || index.file_name()? != "meetings.sqlite" {
        return None;
    }
    let log = match (logs, version) {
        (None, None) => None,
        (Some(folder), Some(version)) => {
            let version = version.to_str()?;
            let ok = (1..=32).contains(&version.len())
                && version.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'));
            if !ok || !folder.is_absolute() || folder.starts_with(&events) {
                return None;
            }
            Some(LogTo { folder, version: version.to_string() })
        }
        _ => return None,
    };
    if let Some(team) = &team {
        if !team.is_absolute() || *team == events || team.starts_with(&events) || events.starts_with(team) {
            return None;
        }
    }
    Some(Args { events, index, log, team })
}
