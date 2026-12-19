//! The picture cache on disk: beside the team area, closed to its owner, left out of the backup once, capped with the
//! photo opened longest ago leaving first, and never holding a photo the area's records no longer list. Over
//! temporary folders; the clock is the test's. Made-up names only. Wired from `lib.rs` as
//! `#[cfg(test)] mod team_pictures_cache_tests;`.

use std::cell::RefCell;
use std::ffi::OsString;
use std::path::Path;

use md5::{Digest, Md5};

use crate::team_area::backup::Runner;
use crate::team_pictures::ask::wanted;
use crate::team_pictures::cache::{dir_for, follow, keep, read, Caps, Stored, CAPS, MAX_CACHE_BYTES, MAX_PICTURE_BYTES};
use crate::team_pictures_tests::{area_with, jpeg, kari_id, meeting, BUDGET, KARI, KARI_LISTED, OLA, STANDUP};

/// A backup runner that keeps what it was asked.
#[derive(Default)]
struct Asked(RefCell<Vec<(String, Vec<OsString>)>>);

impl Runner for Asked {
    fn run(&self, program: &str, args: &[OsString]) -> bool {
        self.0.borrow_mut().push((program.to_string(), args.to_vec()));
        true
    }
}

/// Every file under the cache, as its path below the cache with `/`, sorted.
fn held(area: &Path) -> Vec<String> {
    let root = dir_for(area);
    let mut out = vec![];
    let mut todo = vec![root.clone()];
    while let Some(d) = todo.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                todo.push(p);
            } else {
                out.push(p.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/"));
            }
        }
    }
    out.sort();
    out
}

/// Where Kari's kept photo of these bytes is in the cache: its md5 in hex.
fn kari_file(bytes: &[u8]) -> String {
    let hex: String = Md5::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    format!("{KARI}/{BUDGET}/{hex}")
}

fn sorted(mut v: Vec<String>) -> Vec<String> {
    v.sort();
    v
}

#[test]
fn the_cache_lives_beside_the_area_closed_to_its_owner_and_is_left_out_of_backups_once() {
    let t = tempfile::tempdir().unwrap();
    assert_eq!(dir_for(&t.path().join("team")), t.path().join("team-pictures"));
    assert_eq!(dir_for(&t.path().join("team-dev")), t.path().join("team-dev-pictures"));
    assert_eq!((MAX_CACHE_BYTES, MAX_PICTURE_BYTES), (200 * 1024 * 1024, 32 * 1024 * 1024));
    assert_eq!(CAPS, Caps { total: MAX_CACHE_BYTES, picture: MAX_PICTURE_BYTES });
    let (one, two) = (jpeg(4, 3), jpeg(8, 6));
    let area = area_with(t.path(), &[("photo_01.jpg", &one), ("photo_02.jpg", &two)]);
    let asked = Asked::default();
    for (name, bytes, at) in [("photo_01.jpg", &one, 1_000_000), ("photo_02.jpg", &two, 2_000_000)] {
        let w = wanted(&area, &kari_id(), name).unwrap();
        assert_eq!(keep(&area, &w, bytes, &CAPS, &asked, at), Stored::Yes, "{name}");
    }
    assert_eq!(held(&area), sorted(vec![kari_file(&one), kari_file(&two)]));
    let cache = dir_for(&area);
    let calls = asked.0.borrow().clone();
    if cfg!(target_os = "macos") {
        assert_eq!(calls, [("tmutil".to_string(), vec![OsString::from("addexclusion"), cache.clone().into_os_string()])], "asked once, for the cache folder, when it was made");
    } else {
        assert!(calls.is_empty(), "nothing to ask here: {calls:?}");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        for d in [cache.clone(), cache.join(KARI), cache.join(KARI).join(BUDGET)] {
            assert_eq!(mode(&d), 0o700, "{d:?}");
        }
        assert_eq!(mode(&cache.join(kari_file(&one))), 0o600);
    }
    let w = wanted(&area, &kari_id(), "photo_01.jpg").unwrap();
    assert_eq!(read(&area, &w, 3_000_000), Some(one.clone()));
    let inside: Vec<_> = std::fs::read_dir(area.join(KARI).join(BUDGET)).unwrap().flatten().map(|e| e.file_name()).collect();
    assert_eq!(inside, [OsString::from("team-copy.json")], "nothing of the cache is in the team area, which the index reads");
}

#[test]
fn the_total_cap_holds_at_its_value_and_the_photo_opened_longest_ago_leaves_first() {
    let t = tempfile::tempdir().unwrap();
    let (a, b, c, d) = (vec![1u8; 10], vec![2u8; 10], vec![3u8; 10], vec![4u8; 1]);
    let area = area_with(t.path(), &[("photo_01.jpg", &a), ("photo_02.jpg", &b), ("photo_03.jpg", &c), ("photo_04.jpg", &d)]);
    let caps = Caps { total: 30, picture: MAX_PICTURE_BYTES };
    let w = |n: &str| wanted(&area, &kari_id(), n).unwrap();
    let asked = Asked::default();
    assert_eq!(keep(&area, &w("photo_01.jpg"), &a, &caps, &asked, 1_000_000), Stored::Yes);
    assert_eq!(keep(&area, &w("photo_02.jpg"), &b, &caps, &asked, 2_000_000), Stored::Yes);
    assert_eq!(keep(&area, &w("photo_03.jpg"), &c, &caps, &asked, 3_000_000), Stored::Yes);
    assert_eq!(held(&area), sorted(vec![kari_file(&a), kari_file(&b), kari_file(&c)]), "30 bytes at a cap of 30: all kept");
    assert_eq!(read(&area, &w("photo_01.jpg"), 4_000_000), Some(a.clone()), "reading it counts as opening it");
    assert_eq!(keep(&area, &w("photo_04.jpg"), &d, &caps, &asked, 5_000_000), Stored::Yes);
    assert_eq!(held(&area), sorted(vec![kari_file(&a), kari_file(&c), kari_file(&d)]), "one byte over: B, opened longest ago, left; A was opened after it");
    assert_eq!(read(&area, &w("photo_02.jpg"), 6_000_000), None);
}

#[test]
fn a_photo_larger_than_the_whole_cache_is_handed_over_and_not_kept() {
    let t = tempfile::tempdir().unwrap();
    let (small, large) = (vec![5u8; 3], vec![6u8; 11]);
    let area = area_with(t.path(), &[("photo_01.jpg", &small), ("photo_02.jpg", &large)]);
    let caps = Caps { total: 10, picture: MAX_PICTURE_BYTES };
    let asked = Asked::default();
    let w = |n: &str| wanted(&area, &kari_id(), n).unwrap();
    assert_eq!(keep(&area, &w("photo_01.jpg"), &small, &caps, &asked, 1_000_000), Stored::Yes);
    assert_eq!(keep(&area, &w("photo_02.jpg"), &large, &caps, &asked, 2_000_000), Stored::TooBig);
    assert_eq!(held(&area), [kari_file(&small)], "nothing was dropped for it");
}

#[test]
fn following_the_area_keeps_only_what_its_records_list_and_nothing_once_it_is_gone() {
    let t = tempfile::tempdir().unwrap();
    let (p1, p2, p3, p2b) = (jpeg(4, 3), jpeg(8, 6), jpeg(2, 2), jpeg(16, 12));
    let area = area_with(t.path(), &[("photo_01.jpg", &p1), ("photo_02.jpg", &p2)]);
    meeting(&area, OLA, OLA, STANDUP, &[("photo_01.jpg", &p3)]);
    let asked = Asked::default();
    for (id, name, bytes) in [(kari_id(), "photo_01.jpg", &p1), (kari_id(), "photo_02.jpg", &p2), (format!("{OLA}/{STANDUP}"), "photo_01.jpg", &p3)] {
        let w = wanted(&area, &id, name).unwrap();
        assert_eq!(keep(&area, &w, bytes, &CAPS, &asked, 1_000_000), Stored::Yes, "{id} {name}");
    }
    assert_eq!(held(&area).len(), 3);
    // Kari's second photo changed in the storage and the pass rewrote her record; Ola's meeting left the area.
    meeting(&area, KARI, KARI_LISTED, BUDGET, &[("photo_01.jpg", &p1), ("photo_02.jpg", &p2b)]);
    std::fs::remove_dir_all(area.join(OLA)).unwrap();
    let cache = dir_for(&area);
    std::fs::write(cache.join("stray.txt"), b"x").unwrap();
    std::fs::write(cache.join(KARI).join(BUDGET).join(".cut-off.tmp"), b"x").unwrap();
    follow(&area);
    assert_eq!(held(&area), [kari_file(&p1)], "only the photo the record still lists with its md5");
    assert!(!cache.join(OLA).exists(), "a meeting that left leaves no folder in the cache");
    std::fs::remove_dir_all(&area).unwrap();
    follow(&area);
    assert!(!cache.exists(), "the area gone: the whole cache gone");
    follow(&area);
    assert!(!cache.exists(), "following again changes nothing");
}

#[test]
fn a_photo_whose_meeting_left_or_changed_while_it_was_fetched_is_not_kept() {
    let t = tempfile::tempdir().unwrap();
    let (p1, p2, p2b) = (jpeg(4, 3), jpeg(8, 6), jpeg(16, 12));
    let area = area_with(t.path(), &[("photo_01.jpg", &p1), ("photo_02.jpg", &p2)]);
    let asked = Asked::default();
    let w1 = wanted(&area, &kari_id(), "photo_01.jpg").unwrap();
    let w2 = wanted(&area, &kari_id(), "photo_02.jpg").unwrap();
    meeting(&area, KARI, KARI_LISTED, BUDGET, &[("photo_01.jpg", &p1), ("photo_02.jpg", &p2b)]);
    assert_eq!(keep(&area, &w2, &p2, &CAPS, &asked, 1_000_000), Stored::Gone, "its md5 changed meanwhile");
    std::fs::remove_dir_all(area.join(KARI)).unwrap();
    assert_eq!(keep(&area, &w1, &p1, &CAPS, &asked, 2_000_000), Stored::Gone, "its meeting left meanwhile");
    assert!(held(&area).is_empty());
}

#[test]
fn a_photo_exactly_the_size_of_the_whole_cache_is_kept_and_the_others_leave_for_it() {
    let t = tempfile::tempdir().unwrap();
    let (small, whole) = (vec![5u8; 3], vec![6u8; 10]);
    let area = area_with(t.path(), &[("photo_01.jpg", &small), ("photo_02.jpg", &whole)]);
    let caps = Caps { total: 10, picture: MAX_PICTURE_BYTES };
    let asked = Asked::default();
    let w = |n: &str| wanted(&area, &kari_id(), n).unwrap();
    assert_eq!(keep(&area, &w("photo_01.jpg"), &small, &caps, &asked, 1_000_000), Stored::Yes);
    assert_eq!(keep(&area, &w("photo_02.jpg"), &whole, &caps, &asked, 2_000_000), Stored::Yes, "at the cap, not over it");
    assert_eq!(held(&area), [kari_file(&whole)], "the photo opened longer ago left for it");
}
