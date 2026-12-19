//! The rules of a colleague's photo, as pure functions over a temporary team area: which request names a photo Arvid
//! may fetch, where its address comes from, and what its first bytes must say before anything keeps or shows it. The
//! fixtures here are shared with the cache's and the fetch's tests. Made-up names only. Wired from `lib.rs` as
//! `#[cfg(test)] mod team_pictures_tests;`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use base64::Engine;
use md5::{Digest, Md5};

use crate::meeting_storage::put::name_url;
use crate::team_area::area::write_kept;
use crate::team_area::marker::Kept;
use crate::team_pictures::ask::{url, wanted};
use crate::team_pictures::header::{check, mime_of, MAX_PIXEL_BYTES, MAX_SIDE};
use crate::team_pictures::Code;

pub(crate) const BASE: &str = "https://acmearvidmeetings.blob.core.windows.net/meetings/";
pub(crate) const KARI: &str = "kari@example.com";
/// Kari's email as the storage spells it, which her record keeps.
pub(crate) const KARI_LISTED: &str = "Kari@Example.com";
pub(crate) const BUDGET: &str = "budget-review_2026-12-18_150000";
pub(crate) const OLA: &str = "ola@example.com";
pub(crate) const STANDUP: &str = "standup_2026-12-17_090000";

pub(crate) fn md5(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(Md5::digest(bytes))
}

/// A JPEG's first bytes: its start, an APP0 segment, a baseline frame header of this size, and its end.
pub(crate) fn jpeg(width: u16, height: u16) -> Vec<u8> {
    let mut b = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
    b.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08]);
    b.extend_from_slice(&height.to_be_bytes());
    b.extend_from_slice(&width.to_be_bytes());
    b.extend_from_slice(&[0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9]);
    b
}

/// A PNG's signature and its IHDR chunk with this size.
pub(crate) fn png(width: u32, height: u32) -> Vec<u8> {
    let mut b = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H', b'D', b'R'];
    b.extend_from_slice(&width.to_be_bytes());
    b.extend_from_slice(&height.to_be_bytes());
    b.extend_from_slice(&[0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    b
}

/// One meeting in the team area as the fetch leaves it: its folder and its record, which lists these pictures.
pub(crate) fn meeting(area: &Path, email: &str, listed: &str, folder: &str, pictures: &[(&str, &[u8])]) -> PathBuf {
    let dir = area.join(email).join(folder);
    std::fs::create_dir_all(&dir).unwrap();
    let pictures: BTreeMap<String, String> = pictures.iter().map(|(n, b)| (n.to_string(), md5(b))).collect();
    let kept = Kept { marker: md5(b"marker"), listed_email: listed.to_string(), name: Some("Kari Nordmann".into()), started: Some(1_797_606_000), pictures, ..Kept::default() };
    write_kept(&dir, &kept).unwrap();
    dir
}

/// A team area `<root>/team` holding Kari's meeting with these pictures.
pub(crate) fn area_with(root: &Path, pictures: &[(&str, &[u8])]) -> PathBuf {
    let area = root.join("team");
    meeting(&area, KARI, KARI_LISTED, BUDGET, pictures);
    area
}

pub(crate) fn kari_id() -> String {
    format!("{KARI}/{BUDGET}")
}

#[test]
fn a_request_names_one_colleague_meeting_in_the_area_and_a_photo_its_record_lists() {
    let t = tempfile::tempdir().unwrap();
    let photo = jpeg(4, 3);
    let area = area_with(t.path(), &[("photo_01.jpg", &photo), ("photo_02.png", &png(4, 3))]);
    // A folder with no record, a folder still being built, a record that names another person, and a record whose md5s
    // are not md5s.
    std::fs::create_dir_all(area.join(KARI).join("no-record_2026-12-18_160000")).unwrap();
    meeting(&area, KARI, KARI_LISTED, &format!(".{BUDGET}.part"), &[("photo_01.jpg", &photo)]);
    meeting(&area, OLA, KARI_LISTED, STANDUP, &[("photo_01.jpg", &photo)]);
    let odd = area.join(KARI).join("odd-md5_2026-12-18_170000");
    std::fs::create_dir_all(&odd).unwrap();
    let mut pictures = BTreeMap::new();
    pictures.insert("photo_01.jpg".to_string(), "c2hvcnQ=".to_string());
    pictures.insert("photo_02.jpg".to_string(), "########################".to_string());
    write_kept(&odd, &Kept { listed_email: KARI.into(), pictures, ..Kept::default() }).unwrap();

    let w = wanted(&area, &kari_id(), "photo_01.jpg").expect("Kari's listed photo");
    assert_eq!((w.email.as_str(), w.folder.as_str(), w.listed_email.as_str(), w.name.as_str()), (KARI, BUDGET, KARI_LISTED, "photo_01.jpg"));
    assert_eq!(w.md5, md5(&photo));
    assert!(wanted(&area, &kari_id(), "photo_02.png").is_ok());

    let ids = [
        BUDGET.to_string(),
        format!("{KARI}/"),
        format!("/{BUDGET}"),
        format!("{KARI}/{BUDGET}/photo_01.jpg"),
        format!("{KARI}/../{BUDGET}"),
        format!("../{KARI}/{BUDGET}"),
        format!("KARI@example.com/{BUDGET}"),
        format!("{KARI}/.{BUDGET}.part"),
        format!("{KARI}/no-record_2026-12-18_160000"),
        format!("{KARI}/finnes-ikke_2026-11-20_100000"),
        format!("{KARI}\\{BUDGET}"),
        format!("{OLA}/{STANDUP}"),
        format!("{KARI}/{BUDGET}\u{0}"),
        String::new(),
    ];
    for id in &ids {
        assert_eq!(wanted(&area, id, "photo_01.jpg").map(|_| ()), Err(Code::NotFound), "{id:?}");
    }
    for name in ["photo_03.jpg", "photo_1.jpg", "photo_01.jpeg", "photo_01.gif", "PHOTO_01.JPG", "photo_01.jpg/", "../photo_01.jpg", "transcript.txt", "team-copy.json", "visual.txt", ""] {
        assert_eq!(wanted(&area, &kari_id(), name).map(|_| ()), Err(Code::NotFound), "{name:?}");
    }
    for name in ["photo_01.jpg", "photo_02.jpg"] {
        assert_eq!(wanted(&area, &format!("{KARI}/odd-md5_2026-12-18_170000"), name).map(|_| ()), Err(Code::NotFound), "{name}: an md5 that is not 16 bytes");
    }
    let none = tempfile::tempdir().unwrap();
    assert_eq!(wanted(&none.path().join("team"), &kari_id(), "photo_01.jpg").map(|_| ()), Err(Code::NotFound), "no area at all");
}

#[test]
fn the_address_comes_from_the_record_never_from_the_request() {
    let t = tempfile::tempdir().unwrap();
    let area = area_with(t.path(), &[("photo_01.jpg", &jpeg(4, 3))]);
    let w = wanted(&area, &kari_id(), "photo_01.jpg").unwrap();
    let u = url(BASE, &w);
    assert_eq!(u, name_url(BASE, &format!("{KARI_LISTED}/{BUDGET}/photo_01.jpg")));
    assert!(u.as_str().starts_with(BASE), "{u}");
    assert!(u.as_str().contains(KARI_LISTED), "the storage's own spelling, from the record: {u}");
    assert_eq!((u.query(), u.fragment()), (None, None));
}

#[test]
fn a_photo_s_form_and_size_are_read_from_its_first_bytes_and_held_to_the_limits() {
    assert_eq!((MAX_SIDE, MAX_PIXEL_BYTES), (12_000, 256 * 1024 * 1024));
    assert_eq!((mime_of("photo_01.jpg"), mime_of("photo_02.png")), ("image/jpeg", "image/png"));
    let mut long_ihdr = png(4, 3);
    long_ihdr[11] = 12;
    let rows: Vec<(Vec<u8>, &str, Result<(u32, u32), Code>, &str)> = vec![
        (jpeg(4, 3), "photo_01.jpg", Ok((4, 3)), "a JPEG"),
        (png(4, 3), "photo_02.png", Ok((4, 3)), "a PNG"),
        (jpeg(12_000, 1), "photo_01.jpg", Ok((12_000, 1)), "a side at the limit"),
        (jpeg(1, 12_000), "photo_01.jpg", Ok((1, 12_000)), "the other side at the limit"),
        (jpeg(12_001, 1), "photo_01.jpg", Err(Code::Header), "a side over"),
        (jpeg(1, 12_001), "photo_01.jpg", Err(Code::Header), "the other side over"),
        (png(12_000, 1), "photo_02.png", Ok((12_000, 1)), "a PNG's side at the limit"),
        (png(12_001, 1), "photo_02.png", Err(Code::Header), "a PNG's side over"),
        (png(u32::MAX, u32::MAX), "photo_02.png", Err(Code::Header), "a PNG far over"),
        (jpeg(8_192, 8_192), "photo_01.jpg", Ok((8_192, 8_192)), "256 MiB of pixels exactly"),
        (jpeg(8_192, 8_193), "photo_01.jpg", Err(Code::Header), "one row over 256 MiB"),
        (png(8_193, 8_192), "photo_02.png", Err(Code::Header), "one column over 256 MiB"),
        (jpeg(0, 3), "photo_01.jpg", Err(Code::Header), "no width"),
        (png(4, 0), "photo_02.png", Err(Code::Header), "no height"),
        (long_ihdr, "photo_02.png", Err(Code::Header), "an IHDR of another length"),
        (png(4, 3), "photo_01.jpg", Err(Code::Form), "a PNG named .jpg"),
        (jpeg(4, 3), "photo_02.png", Err(Code::Form), "a JPEG named .png"),
        (jpeg(4, 3)[..20].to_vec(), "photo_01.jpg", Err(Code::Header), "a JPEG cut before its frame header"),
        (png(4, 3)[..20].to_vec(), "photo_02.png", Err(Code::Header), "a PNG cut inside its header"),
        (vec![0xFF, 0xD8, 0xFF], "photo_01.jpg", Err(Code::Header), "only a JPEG's start"),
        (Vec::new(), "photo_01.jpg", Err(Code::Form), "nothing"),
        (b"<html>photo</html>".to_vec(), "photo_02.png", Err(Code::Form), "not a picture"),
    ];
    for (bytes, name, want, why) in rows {
        assert_eq!(check(&bytes, name), want, "{why}");
    }
}

#[test]
fn a_progressive_jpeg_s_size_is_read_like_a_baseline_one() {
    let mut progressive = jpeg(4, 3);
    assert_eq!(progressive[20..22], [0xFF, 0xC0], "the fixture's frame header");
    progressive[21] = 0xC2;
    assert_eq!(check(&progressive, "photo_01.jpg"), Ok((4, 3)));
    progressive[21] = 0xC4;
    assert_eq!(check(&progressive, "photo_01.jpg"), Err(Code::Header), "a table is no frame header");
}

#[test]
fn a_request_reaches_a_record_only_by_the_area_s_own_spelling_of_a_real_folder() {
    let t = tempfile::tempdir().unwrap();
    let area = area_with(t.path(), &[("photo_01.jpg", &jpeg(4, 3))]);
    let mut ids = vec![format!("{KARI}/{}", BUDGET.to_uppercase())];
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(area.join(KARI).join(BUDGET), area.join(KARI).join("link_2026-12-18_150000")).unwrap();
        std::os::unix::fs::symlink(area.join(KARI), area.join("link@example.com")).unwrap();
        ids.push(format!("{KARI}/link_2026-12-18_150000"));
        ids.push(format!("link@example.com/{BUDGET}"));
    }
    for id in &ids {
        assert_eq!(wanted(&area, id, "photo_01.jpg").map(|_| ()), Err(Code::NotFound), "{id}: a case twin of the folder, or a link to a listed folder");
    }
    assert!(wanted(&area, &kari_id(), "photo_01.jpg").is_ok());
}
