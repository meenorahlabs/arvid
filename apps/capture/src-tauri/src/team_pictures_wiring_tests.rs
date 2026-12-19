//! The picture cache's place in Arvid: its one command is admitted first and registered once and goes through the one
//! fetch after the index's own team rule; the folder reaches only named pieces of the team area, the uploader, the team
//! state and the index; only the team area's removals and the app's wiring reach it; every removal and every pass of
//! the team area ends with the cache following the area; and a photo goes to the storage only through the uploader's
//! client, without waiting for a pass. Wired from `lib.rs` as `#[cfg(test)] mod team_pictures_wiring_tests;`.

/// A file's own code, without its tests.
fn prod(text: &str) -> &str {
    text.split_once(concat!("#[cfg(test)]\n", "mod tests {")).map_or(text, |(p, _)| p)
}

/// The body of the top-level `fn <name>(` in `src`, up to its closing brace at the start of a line.
fn body<'a>(src: &'a str, name: &str) -> &'a str {
    let rest = src.split_once(&format!("fn {name}(")).unwrap_or_else(|| panic!("no fn {name}")).1;
    rest.split_once("\n}\n").expect("the function ends at a closing brace").0
}

/// Every Rust file under `src/` but the tests and fakes, as (its path under `src/` with `/`, its own code).
fn sources() -> Vec<(String, String)> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut out = vec![];
    let mut dirs = vec![std::path::PathBuf::from(root)];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                dirs.push(p);
                continue;
            }
            let rel = p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            if !rel.ends_with(".rs") || rel.ends_with("_tests.rs") || rel.ends_with("_fake.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            out.push((rel, prod(&text).to_string()));
        }
    }
    assert!(out.len() > 100, "the walk found {} files", out.len());
    out
}

fn pictures() -> Vec<(String, String)> {
    let files: Vec<(String, String)> = sources().into_iter().filter(|(r, _)| r.starts_with("team_pictures/")).collect();
    assert!(files.len() >= 5, "the walk found {} files of the picture folder", files.len());
    files
}

#[test]
fn the_picture_command_is_admitted_first_registered_once_and_fetches_after_the_index_s_team_rule() {
    let src = prod(include_str!("team_pictures/mod.rs"));
    let commands: Vec<&str> = src.split("#[tauri::command]").skip(1).collect();
    assert_eq!(commands.len(), 1, "team_picture_get");
    let first = commands[0].split_once("{\n").expect("a body").1.lines().next().unwrap_or("");
    assert!(first.contains("connection::allowed(direct_mode::on(), window.label())"), "{first}");
    assert!(src.contains("pub async fn team_picture_get(") && src.contains("app::for_app(") && src.contains("Why::Page"));
    assert!(src.contains("tauri::ipc::Response"), "the bytes go to the window as they are; the window gets no file access");
    let lib = include_str!("lib.rs");
    for line in ["            team_pictures::team_picture_get,\n", "mod team_pictures;\n"] {
        assert_eq!(lib.matches(line).count(), 1, "{line:?}");
    }
    let calls: usize = pictures().iter().map(|(_, t)| t.matches("fetch::one(").count()).sum();
    assert_eq!(calls, 1, "one caller of the fetch");
    let app = prod(include_str!("team_pictures/app.rs"));
    let for_app = body(app, "for_app");
    let at = |w: &str| for_app.find(w).unwrap_or_else(|| panic!("for_app lacks {w}"));
    assert!(at("team_root_for(") < at("AppIo::of(") && at("AppIo::of(") < at("answer("), "the index's own team rule first: nothing is read where the team's meetings do not show");
    assert_eq!(for_app.matches("area_dir(").count(), 1, "the folder is only ever the one the rule gives");
    assert!(!for_app.contains("fetch::one("), "for_app only fills the decision's plain values");
    assert!(body(app, "answer").contains("fetch::one("), "the decision is the one that fetches");
}

#[test]
fn the_picture_folder_reaches_only_named_pieces_of_the_area_the_uploader_the_team_state_and_the_index() {
    let allowed: [(&str, &[&str]); 4] = [
        (
            "team_area::",
            &["team_area::app_io::area_dir(", "team_area::app_io::AppIo", "team_area::area::read_kept", "team_area::area::local_folders", "team_area::area::write_file", "team_area::marker::Kept", "team_area::fetch::FetchIo", "team_area::backup::"],
        ),
        (
            "meeting_storage::",
            &["meeting_storage::request::", "meeting_storage::put::name_url", "meeting_storage::put::classify", "meeting_storage::put::list_headers", "meeting_storage::names::segment_ok", "meeting_storage::plan::allowed", "meeting_storage::safe_code"],
        ),
        ("team::", &["team::connection::now(", "team::connection::ended(", "team::connection::allowed(", "team::switch::on(", "team::refusal::Answer"]),
        ("index::", &["index::team_root_for(", "index::stored_enabled("]),
    ];
    for (rel, text) in pictures() {
        for (prefix, ok) in allowed {
            for (at, _) in text.match_indices(prefix) {
                if text[..at].chars().last().is_some_and(|c| c.is_alphanumeric() || c == '_') {
                    continue;
                }
                assert!(ok.iter().any(|a| text[at..].starts_with(a)), "{rel}: {}", text[at..].lines().next().unwrap_or(""));
            }
        }
    }
}

#[test]
fn only_the_team_area_s_removals_and_the_app_s_wiring_reach_the_picture_folder() {
    let mut callers: Vec<String> = sources().into_iter().filter(|(rel, text)| !rel.starts_with("team_pictures/") && text.contains("team_pictures")).map(|(rel, _)| rel).collect();
    callers.sort();
    assert_eq!(callers, ["lib.rs", "team_area/run.rs"]);
    let run = prod(include_str!("team_area/run.rs"));
    assert_eq!(run.matches("team_pictures::").count(), 3, "three calls");
    assert_eq!(run.matches("crate::team_pictures::follow(").count(), 3, "each of them the one remover");
}

#[test]
fn every_removal_and_every_pass_of_the_team_area_ends_with_the_cache_following_it() {
    let run = prod(include_str!("team_area/run.rs"));
    for name in ["remove_at", "remove_now", "fetch_now"] {
        let b = body(run, name);
        let follow = b.find("team_pictures::follow(").unwrap_or_else(|| panic!("{name} does not follow"));
        let removed = b.rfind("remove_area(").unwrap_or_else(|| panic!("{name} removes nothing"));
        assert!(removed < follow, "{name}: the area first, then the cache");
    }
    let fetch = body(run, "fetch_now");
    assert!(fetch.find("fetch::pass(").unwrap() < fetch.find("team_pictures::follow(").unwrap(), "after a pass too");
    let cache = prod(include_str!("team_pictures/cache.rs"));
    assert!(body(cache, "follow").contains("lock("), "following takes the picture lock");
    let keep = body(cache, "keep");
    let at = |w: &str| keep.find(w).unwrap_or_else(|| panic!("keep lacks {w}"));
    assert!(at("lock(") < at("wanted(") && at("wanted(") < at("write_file("), "keep asks the record again under the lock, before it writes");
    assert!(body(cache, "read").contains("lock("), "reading takes it too");
}

#[test]
fn a_photo_goes_to_the_storage_only_through_the_uploader_s_client_and_never_waits_for_a_pass() {
    for (rel, text) in pictures() {
        // A log line is written with `eprintln!`, as the team area writes its own; nothing goes to the standard output.
        let text = text.replace("eprintln!", "");
        for word in ["reqwest", "Client::", "tauri_plugin_http", ".bearer_auth(", "one_pass(", "StorageState", "println!", "print!(", "dbg!("] {
            assert!(!text.contains(word), "{rel}: {word}");
        }
    }
    assert!(prod(include_str!("team_pictures/app.rs")).contains("AppIo::of("), "the requests' owner is the team area's: the team token, the refusal record, send_get");
    let fetch = prod(include_str!("team_pictures/fetch.rs"));
    assert!(fetch.contains("request::attempt(") && fetch.contains("request::first_token("), "the uploader's one request loop");
}

#[test]
fn the_door_s_listener_starts_only_where_team_meetings_are_on_and_answers_through_the_one_fetch() {
    let door = prod(include_str!("team_pictures/door.rs"));
    let start = body(door, "start");
    let at = |w: &str| start.find(w).unwrap_or_else(|| panic!("start lacks {w}"));
    assert!(at("team::switch::on(") < at("listen::"), "no listener where team meetings are off at start");
    assert!(door.contains("app::for_app(") && door.contains("Why::Door"), "the door's photo is the window's fetch");
    let listen = prod(include_str!("team_pictures/listen.rs"));
    for w in ["first_pipe_instance(true)", "reject_remote_clients(true)", "from_mode(0o700)", "getrandom::"] {
        assert!(listen.contains(w), "listen.rs lacks {w}");
    }
    let open = body(listen, "open_pipe");
    assert!(open.find(".create(").unwrap() < open.find("PIPE_FILE").unwrap(), "the name is written only after the pipe exists");
    for w in ["TcpListener", "TcpStream", "UdpSocket", "std::net", "0.0.0.0", "127.0.0.1", "localhost"] {
        assert!(!listen.contains(w) && !door.contains(w), "{w}");
    }
    let lib = include_str!("lib.rs");
    assert_eq!(lib.matches("team_pictures::door::start(app.handle());").count(), 1);
    assert_eq!(lib.matches("mod index_door_tests;").count(), 1);
}
