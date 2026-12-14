//! The reasons a scan keeps for the meeting folders it could not fully use, and the changes it reports to its observer.
//! A folder ends a scan read, couldn't be read (`denied`, `missing`, `read_error`), not a meeting (`no_meeting_files`,
//! `help_question`) or read in part (`details_unreadable`, `text_cut`). Only the error's kind and its OS error number
//! are ever kept, never its message.

use std::io::{self, ErrorKind};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Code {
    Denied,
    Missing,
    ReadError,
    NewerFormat,
    NoMeetingFiles,
    HelpQuestion,
    DetailsUnreadable,
    TextCut,
}

impl Code {
    pub const ALL: [Code; 8] = [
        Code::Denied,
        Code::Missing,
        Code::ReadError,
        Code::NewerFormat,
        Code::NoMeetingFiles,
        Code::HelpQuestion,
        Code::DetailsUnreadable,
        Code::TextCut,
    ];

    pub fn word(self) -> &'static str {
        match self {
            Code::Denied => "denied",
            Code::Missing => "missing",
            Code::ReadError => "read_error",
            Code::NewerFormat => "newer_format",
            Code::NoMeetingFiles => "no_meeting_files",
            Code::HelpQuestion => "help_question",
            Code::DetailsUnreadable => "details_unreadable",
            Code::TextCut => "text_cut",
        }
    }

    pub fn sentence(self) -> &'static str {
        match self {
            Code::Denied => "Arvid isn't allowed to open this folder or a file in it.",
            Code::Missing => "A file disappeared while Arvid was reading it.",
            Code::ReadError => "Arvid couldn't read a file in this folder.",
            Code::NewerFormat => "This meeting was saved by a newer Arvid. Update Arvid to read it.",
            Code::NoMeetingFiles => "There is no transcript and no meeting details in this folder.",
            Code::HelpQuestion => "This is one of Arvid's own Help questions, not a meeting.",
            Code::DetailsUnreadable => "The meeting details file couldn't be read, so the meeting is listed by its folder name.",
            Code::TextCut => "A file is too long; Arvid read only its first part.",
        }
    }

    pub fn from_word(word: &str) -> Option<Code> {
        Code::ALL.into_iter().find(|c| c.word() == word)
    }

    /// The outcome "couldn't be read", the only one counted on the screen and in the meetings tool.
    pub fn counted(self) -> bool {
        matches!(self, Code::Denied | Code::Missing | Code::ReadError | Code::NewerFormat)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    Unreadable { folder: String, code: Code, error_kind: String, os_error: Option<i32> },
    NotAMeeting { folder: String, code: Code },
    ReadInPart { folder: String, code: Code, files: Vec<String> },
    Resolved { folder: String, was: Code, gone: bool },
}

/// What the reader puts in the error for a meeting a newer Arvid saved, so `read_code` knows it by this marker and
/// not by its kind or message.
#[derive(Debug)]
struct SavedByNewer;

impl std::fmt::Display for SavedByNewer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(Code::NewerFormat.sentence())
    }
}

impl std::error::Error for SavedByNewer {}

/// The error for a meeting folder whose format is newer than this Arvid reads.
pub(crate) fn newer_format_error() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, SavedByNewer)
}

pub fn read_code(e: &io::Error) -> Code {
    if e.get_ref().is_some_and(|inner| inner.is::<SavedByNewer>()) {
        return Code::NewerFormat;
    }
    match e.kind() {
        ErrorKind::NotFound => Code::Missing,
        ErrorKind::PermissionDenied => Code::Denied,
        _ => Code::ReadError,
    }
}
