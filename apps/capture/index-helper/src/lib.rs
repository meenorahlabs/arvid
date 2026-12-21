//! Arvid's meetings index.

pub mod args;
pub mod check;
pub mod folder;
pub mod index_log;
pub mod list;
pub mod log_lines;
pub mod mcp;
pub mod mcp_arvid;
pub mod mcp_index;
pub mod mcp_meeting;
pub mod mcp_notes;
pub mod mcp_pictures;
pub mod mcp_running;
pub mod mcp_team;
pub mod mcp_team_picture;
pub mod mcp_tools;
pub mod note_file;
pub mod outcomes;
pub mod passages;
pub mod plugin_seen;
pub mod plugin_version;
pub mod previews;
pub mod protocol;
pub mod scan;
pub mod search;
pub mod settings;
pub mod state;
pub mod store;
pub mod team_root;
mod writer;

/// Raised when what is stored changes (`schema.sql`, or what the reader or the cutting put into it); an index with another version is made again.
pub const INDEX_VERSION: i32 = 4;
pub const VECTORS_VERSION: i32 = 1;
/// `"ARVI"` in ASCII, the same in both files.
pub const APPLICATION_ID: i32 = 0x4152_5649;
pub const INDEX_FILE: &str = "meetings.sqlite";
pub const VECTORS_FILE: &str = "vectors.sqlite";
