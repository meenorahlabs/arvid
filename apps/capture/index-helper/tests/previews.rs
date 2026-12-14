//! The smaller copies of large pictures: for each `photo_<digits>.jpg|jpeg|png` file over 1 MiB at the top of a
//! meeting folder, a JPEG at most 1600 pixels on its long side in the folder's `.thumbnails`, named `<original
//! name>.jpg`, made right after a scan or rebuild has answered and kept current by file times. The pass writes only
//! inside `.thumbnails` and only names of its own forms, never follows a link, skips a picture it cannot make, gives
//! way to the next job, and leaves one log line with counts only. The pictures here are written by the tests
//! themselves (a PNG with stored, uncompressed data is large whatever it shows, and quick to make in a debug build).

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;

use std::cell::Cell;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use arvid_index::previews::{self, Failed, Report};
use arvid_index::state::{Phase, Shared};
use arvid_index::store::Opened;
use image::{GenericImageView, ImageFormat, Rgb, RgbImage};
use serde_json::json;

use fixtures::{empty, write, Fixture};
use process::{Helper, BOUND};

const MIB: usize = 1_048_576;
const MEETING: &str = "fjelltur_2026-01-05_100000";
const OTHER: &str = "styremote_2026-01-06_090000";
/// A made-up word in a meeting folder's name, for the log checks.
const MARKED: &str = "zqxmerke-hyttetur_2026-01-07_100000";
const MARKED_TOO: &str = "zqxmerke-dugnad_2026-01-08_100000";

fn crc32(bytes: &[u8]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for &b in bytes {
        c ^= u32::from(b);
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
        }
    }
    !c
}

fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for &x in bytes {
        a = (a + u32::from(x)) % 65_521;
        b = (b + a) % 65_521;
    }
    (b << 16) | a
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let crc = crc32(&out[start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

fn ihdr(w: u32, h: u32, alpha: bool) -> Vec<u8> {
    let mut d = Vec::new();
    d.extend_from_slice(&w.to_be_bytes());
    d.extend_from_slice(&h.to_be_bytes());
    d.extend_from_slice(&[8, if alpha { 6 } else { 2 }, 0, 0, 0]);
    d
}

/// A PNG of `w` × `h` pixels, RGB or RGBA, its image data stored in uncompressed deflate blocks: the file is about
/// `w * h * 3` (or `* 4`) bytes whatever the pixels show.
fn png(w: u32, h: u32, alpha: bool, pixel: impl Fn(u32, u32) -> [u8; 4]) -> Vec<u8> {
    let n = if alpha { 4 } else { 3 };
    let mut raw = Vec::with_capacity((w as usize * n + 1) * h as usize);
    for y in 0..h {
        raw.push(0);
        for x in 0..w {
            raw.extend_from_slice(&pixel(x, y)[..n]);
        }
    }
    let mut z = vec![0x78, 0x01];
    let blocks: Vec<&[u8]> = raw.chunks(65_535).collect();
    for (i, b) in blocks.iter().enumerate() {
        z.push(u8::from(i + 1 == blocks.len()));
        let len = b.len() as u16;
        z.extend_from_slice(&len.to_le_bytes());
        z.extend_from_slice(&(!len).to_le_bytes());
        z.extend_from_slice(b);
    }
    z.extend_from_slice(&adler32(&raw).to_be_bytes());
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    chunk(&mut out, b"IHDR", &ihdr(w, h, alpha));
    chunk(&mut out, b"IDAT", &z);
    chunk(&mut out, b"IEND", &[]);
    out
}

/// A PNG whose header says `w` × `h` and whose image data is one empty stored block: the header can be read, the
/// pixels are missing.
fn png_header_only(w: u32, h: u32, alpha: bool) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    chunk(&mut out, b"IHDR", &ihdr(w, h, alpha));
    chunk(&mut out, b"IDAT", &[0x78, 0x01, 0x01, 0x00, 0x00, 0xFF, 0xFF, 0x00, 0x00, 0x00, 0x01]);
    chunk(&mut out, b"IEND", &[]);
    out
}

/// A real 640 × 640 RGBA PNG of 1,639,233 bytes, over 1 MiB; `seed` makes each one different.
fn big_png(seed: u8) -> Vec<u8> {
    png(640, 640, true, |x, y| [(x as u8).wrapping_mul(seed), y as u8, seed, 255])
}

fn jpeg(img: &RgbImage) -> Vec<u8> {
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90).encode_image(img).unwrap();
    out
}

/// `jpeg` with an EXIF block right after its start marker whose orientation tag (0x0112) is `value`.
fn with_orientation(jpeg: &[u8], value: u16) -> Vec<u8> {
    let mut exif = b"Exif\0\0MM\0\x2a\0\0\0\x08".to_vec();
    exif.extend_from_slice(&1u16.to_be_bytes());
    exif.extend_from_slice(&0x0112u16.to_be_bytes());
    exif.extend_from_slice(&3u16.to_be_bytes());
    exif.extend_from_slice(&1u32.to_be_bytes());
    exif.extend_from_slice(&value.to_be_bytes());
    exif.extend_from_slice(&[0, 0]);
    exif.extend_from_slice(&0u32.to_be_bytes());
    let mut out = jpeg[..2].to_vec();
    out.extend_from_slice(&[0xFF, 0xE1]);
    out.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(&exif);
    out.extend_from_slice(&jpeg[2..]);
    out
}

/// A file of 1 MiB + 1 bytes starting with `tag` (not a picture; for the passes with a fake maker).
fn large(tag: &str) -> Vec<u8> {
    let mut b = tag.as_bytes().to_vec();
    b.resize(MIB + 1, b'.');
    b
}

/// The fake maker: the copy is `copy:` and the original's first 5 bytes, so each copy names its original.
fn fake(bytes: &[u8]) -> Result<Vec<u8>, Failed> {
    let mut out = b"copy:".to_vec();
    out.extend_from_slice(&bytes[..5.min(bytes.len())]);
    Ok(out)
}

/// The fake maker with bad pictures: by the original's first 5 bytes, a panic, each failure, a copy one byte over
/// 1 MiB and one of exactly 1 MiB.
fn picky(bytes: &[u8]) -> Result<Vec<u8>, Failed> {
    match &bytes[..5] {
        b"PANIC" => panic!("a picture the maker cannot handle"),
        b"ERROR" => Err(Failed::Decode),
        b"LIMIT" => Err(Failed::Limits),
        b"HUGE_" => Ok(vec![0xAB; MIB + 1]),
        b"EXACT" => Ok(vec![0xCD; MIB]),
        _ => fake(bytes),
    }
}

fn never() -> bool {
    false
}

fn report(made: usize, failed: usize, removed: usize, stopped: bool) -> Report {
    Report { made, failed, removed, stopped }
}

/// A meeting folder with its `meeting.json` and a one-line transcript.
fn meeting(f: &Fixture, id: &str) -> PathBuf {
    let d = f.folder(id);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Fjelltur","startedAt":"2026-01-05T09:00:00.000Z"}"#);
    write(&d, "transcript.txt", "[00:00:01] Vi går opp til hytta.\n");
    d
}

fn thumbs(d: &Path) -> PathBuf {
    d.join(previews::FOLDER)
}

/// The names in `dir`, sorted; none when it does not exist.
fn names(dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = match fs::read_dir(dir) {
        Ok(rd) => rd.map(|e| e.unwrap().file_name().into_string().unwrap()).collect(),
        Err(_) => Vec::new(),
    };
    out.sort();
    out
}

/// Every file under `dir` outside `.thumbnails` folders, with its bytes and modified time.
fn outside(dir: &Path) -> Vec<(PathBuf, Vec<u8>, Option<SystemTime>)> {
    let mut out = Vec::new();
    let mut folders = vec![dir.to_path_buf()];
    while let Some(d) = folders.pop() {
        for e in fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            let m = fs::symlink_metadata(&p).unwrap();
            if m.is_dir() {
                if p.file_name() != Some(OsStr::new(previews::FOLDER)) {
                    folders.push(p);
                }
            } else {
                out.push((p.clone(), fs::read(&p).unwrap_or_default(), m.modified().ok()));
            }
        }
    }
    out.sort();
    out
}

fn set_time(p: &Path, t: SystemTime) {
    File::options().write(true).open(p).unwrap().set_modified(t).unwrap();
}

/// Waits, at most `BOUND`, until the helper's log holds `n` lines `arvid-index: previews …`, and answers them.
fn previews_lines(h: &Helper, n: usize) -> Vec<String> {
    let start = Instant::now();
    loop {
        let log = h.stderr();
        let lines: Vec<String> = log.lines().filter(|l| l.starts_with("arvid-index: previews ")).map(str::to_string).collect();
        if lines.len() >= n {
            return lines;
        }
        assert!(start.elapsed() < BOUND, "{} previews lines within the bound, not {n}:\n{log}", lines.len());
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// `made` and `failed` of a line `arvid-index: previews made=<n> failed=<n> ms=<n>`, which has exactly that form.
fn counts(line: &str) -> (usize, usize) {
    let rest = line.strip_prefix("arvid-index: previews made=").unwrap_or_else(|| panic!("{line:?}"));
    let (made, rest) = rest.split_once(" failed=").unwrap_or_else(|| panic!("{line:?}"));
    let (failed, ms) = rest.split_once(" ms=").unwrap_or_else(|| panic!("{line:?}"));
    for n in [made, failed, ms] {
        assert!(!n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()), "{line:?}");
    }
    (made.parse().unwrap(), failed.parse().unwrap())
}

/// Two meetings with two real pictures over 1 MiB each, for the helper's own runs.
fn four_pictures() -> Fixture {
    let f = empty();
    for (i, id) in [MARKED, MARKED_TOO].into_iter().enumerate() {
        let d = meeting(&f, id);
        write(&d, "photo_01.png", big_png(3 + 2 * i as u8));
        write(&d, "photo_02.png", big_png(4 + 2 * i as u8));
    }
    f
}

#[test]
fn make_keeps_the_shape_within_1600_pixels_and_never_enlarges() {
    for (w, h, want) in [(2400, 300, (1600, 200)), (300, 2400, (200, 1600)), (1000, 400, (1000, 400)), (1600, 50, (1600, 50))] {
        let original = png(w, h, false, |x, _| [(x % 256) as u8, 90, 160, 255]);
        let copy = previews::make(&original).unwrap_or_else(|e| panic!("{w}x{h}: {e:?}"));
        assert_eq!(image::guess_format(&copy).unwrap(), ImageFormat::Jpeg, "{w}x{h}");
        assert_eq!(image::load_from_memory(&copy).unwrap().dimensions(), want, "{w}x{h}");
    }
    let photo = jpeg(&RgbImage::from_pixel(3200, 200, Rgb([200, 120, 40])));
    assert_eq!(image::load_from_memory(&previews::make(&photo).unwrap()).unwrap().dimensions(), (1600, 100), "a JPEG original");
}

#[test]
fn make_turns_a_picture_by_its_exif_orientation() {
    // 400 × 100, the left half red and the right half blue; orientation 6 is "turn 90 degrees clockwise to show".
    let img = RgbImage::from_fn(400, 100, |x, _| if x < 200 { Rgb([230, 20, 20]) } else { Rgb([20, 20, 230]) });
    let shown = image::load_from_memory(&previews::make(&with_orientation(&jpeg(&img), 6)).unwrap()).unwrap().to_rgb8();
    assert_eq!(shown.dimensions(), (100, 400), "turned upright");
    let (top, bottom) = (shown.get_pixel(50, 50), shown.get_pixel(50, 350));
    assert!(top[0] > 150 && top[2] < 100, "red on top after a clockwise turn: {top:?}");
    assert!(bottom[2] > 150 && bottom[0] < 100, "blue at the bottom: {bottom:?}");
    let plain = image::load_from_memory(&previews::make(&jpeg(&img)).unwrap()).unwrap();
    assert_eq!(plain.dimensions(), (400, 100), "without an orientation the picture stays as it is");
}

#[test]
fn make_flattens_transparency_onto_white() {
    // 32 × 16: the left half fully transparent over black, the right half opaque black.
    let original = png(32, 16, true, |x, _| if x < 16 { [0, 0, 0, 0] } else { [0, 0, 0, 255] });
    let shown = image::load_from_memory(&previews::make(&original).unwrap()).unwrap().to_luma8();
    assert!(shown.get_pixel(4, 8)[0] > 235, "the transparent half is white: {:?}", shown.get_pixel(4, 8));
    assert!(shown.get_pixel(27, 8)[0] < 25, "the opaque half stays black: {:?}", shown.get_pixel(27, 8));
}

#[test]
fn make_refuses_a_picture_over_the_limits_from_its_header() {
    assert_eq!(previews::make(&png_header_only(20_000, 20_000, false)), Err(Failed::Limits), "20000 pixels a side");
    assert_eq!(previews::make(&png_header_only(12_001, 1, false)), Err(Failed::Limits), "one pixel over 12000 a side");
    assert_eq!(previews::make(&png_header_only(11_000, 11_000, true)), Err(Failed::Limits), "484 MB of pixels, over 256 MiB");
    assert_eq!(previews::make(&png_header_only(12_000, 1, false)), Err(Failed::Decode), "within the limits; its pixels are missing");
    assert_eq!(previews::make(b"not a picture at all"), Err(Failed::Decode));
}

#[test]
fn the_pass_makes_one_copy_for_each_large_jpeg_or_png() {
    let f = empty();
    let d = meeting(&f, MEETING);
    write(&d, "photo_01.jpg", large("JPG01"));
    write(&d, "photo_02.png", large("PNG02"));
    write(&d, "photo_03.JPEG", large("JPE03"));
    write(&d, "photo_04.jpg", vec![b'x'; MIB]);
    for name in ["photo_05.gif", "photo_06.webp", "photo_07.heic", "picture_08.jpg", "photo_.jpg", "photo_09.jpg.txt", "notes.txt"] {
        write(&d, name, large("OTHER"));
    }
    fs::create_dir(d.join("photo_11.jpg")).unwrap();
    let o = meeting(&f, OTHER);
    write(&o, "photo_10.png", large("PNG10"));
    let hidden = f.folder(".skjult_2026-01-01_000000");
    write(&hidden, "photo_01.jpg", large("HIDDN"));
    let before = outside(&f.events);
    assert_eq!(previews::pass_with(&f.events, &never, &fake), report(4, 0, 0, false));
    assert_eq!(names(&thumbs(&d)), ["photo_01.jpg.jpg", "photo_02.png.jpg", "photo_03.JPEG.jpg"]);
    assert_eq!(names(&thumbs(&o)), ["photo_10.png.jpg"]);
    assert_eq!(fs::read(thumbs(&d).join("photo_01.jpg.jpg")).unwrap(), b"copy:JPG01");
    assert_eq!(fs::read(thumbs(&d).join("photo_03.JPEG.jpg")).unwrap(), b"copy:JPE03");
    assert_eq!(fs::read(thumbs(&o).join("photo_10.png.jpg")).unwrap(), b"copy:PNG10");
    assert!(!thumbs(&hidden).exists(), "a hidden folder is no meeting folder");
    assert_eq!(outside(&f.events), before, "a file outside .thumbnails changed");
    assert_eq!(previews::pass_with(&f.events, &never, &fake), report(0, 0, 0, false), "every copy is current");
    assert_eq!(previews::pass_with(&f.events, &never, &picky), report(0, 0, 0, false), "a current copy is not made again");
}

#[test]
fn a_stale_copy_is_made_again_and_one_whose_picture_is_gone_is_removed() {
    let f = empty();
    let d = meeting(&f, MEETING);
    let t = thumbs(&d);
    write(&d, "photo_01.jpg", large("NEW01"));
    write(&d, "photo_02.jpg", large("NEW02"));
    write(&t, "photo_01.jpg.jpg", b"old");
    write(&t, "photo_02.jpg.jpg", b"kept");
    write(&t, "photo_03.png.jpg", b"gone");
    write(&t, "photo_04.jpg.jpg.tmp", b"left over");
    let at = UNIX_EPOCH + Duration::from_secs(1_790_000_000);
    set_time(&d.join("photo_01.jpg"), at);
    set_time(&t.join("photo_01.jpg.jpg"), at - Duration::from_secs(60));
    set_time(&d.join("photo_02.jpg"), at);
    set_time(&t.join("photo_02.jpg.jpg"), at);
    assert_eq!(previews::pass_with(&f.events, &never, &fake), report(1, 0, 2, false));
    assert_eq!(fs::read(t.join("photo_01.jpg.jpg")).unwrap(), b"copy:NEW01", "older than its picture: made again");
    assert_eq!(fs::read(t.join("photo_02.jpg.jpg")).unwrap(), b"kept", "the same time as its picture: current");
    assert_eq!(names(&t), ["photo_01.jpg.jpg", "photo_02.jpg.jpg"], "the copy of a gone picture and the temp file are removed");
    fs::remove_file(d.join("photo_01.jpg")).unwrap();
    fs::remove_file(d.join("photo_02.jpg")).unwrap();
    assert_eq!(previews::pass_with(&f.events, &never, &fake), report(0, 0, 2, false));
    assert!(!t.exists(), ".thumbnails is removed once empty");
    assert_eq!(names(&d), ["meeting.json", "transcript.txt"]);
}

#[test]
fn the_pass_keeps_what_is_not_its_own() {
    let f = empty();
    let d = meeting(&f, MEETING);
    let t = thumbs(&d);
    write(&d, "photo_01.jpg", large("JPG01"));
    for name in ["notes.txt", "photo_01.jpg", "photo_02.gif.jpg", "photo_x3.png.jpg", "photo_04.png.jpg.bak"] {
        write(&t, name, b"someone else's");
    }
    fs::create_dir(t.join("photo_05.png.jpg")).unwrap();
    write(&t, "photo_06.jpg.jpg.tmp", b"left over, its picture gone");
    write(&t, "photo_01.jpg.jpg.tmp", b"left over");
    let o = meeting(&f, OTHER);
    write(&o, "photo_02.png", large("PNG02"));
    write(&o, previews::FOLDER, b"a file, not a folder");
    assert_eq!(previews::pass_with(&f.events, &never, &fake), report(1, 0, 2, false));
    assert_eq!(
        names(&t),
        ["notes.txt", "photo_01.jpg", "photo_01.jpg.jpg", "photo_02.gif.jpg", "photo_04.png.jpg.bak", "photo_05.png.jpg", "photo_x3.png.jpg"]
    );
    for name in ["notes.txt", "photo_01.jpg", "photo_02.gif.jpg", "photo_x3.png.jpg", "photo_04.png.jpg.bak"] {
        assert_eq!(fs::read(t.join(name)).unwrap(), b"someone else's", "{name}");
    }
    assert!(t.join("photo_05.png.jpg").is_dir());
    assert_eq!(fs::read(o.join(previews::FOLDER)).unwrap(), b"a file, not a folder", "a .thumbnails that is a file is left alone");
    assert_eq!(names(&o), [".thumbnails", "meeting.json", "photo_02.png", "transcript.txt"]);
    fs::remove_file(d.join("photo_01.jpg")).unwrap();
    assert_eq!(previews::pass_with(&f.events, &never, &fake), report(0, 0, 1, false));
    assert_eq!(names(&t).len(), 6, "only its own copy went; a folder holding other files stays");
}

#[cfg(unix)]
#[test]
fn the_pass_never_follows_a_link() {
    use std::os::unix::fs::symlink;
    let f = empty();
    let away = f.dir.path().join("utenfor");
    fs::create_dir_all(away.join("mappe")).unwrap();
    fs::write(away.join("bilde.jpg"), large("AWAY1")).unwrap();
    fs::write(away.join("kopi.jpg"), b"outside").unwrap();
    let d = meeting(&f, MEETING);
    write(&d, "photo_01.jpg", large("JPG01"));
    symlink(away.join("mappe"), thumbs(&d)).unwrap();
    let o = meeting(&f, OTHER);
    let t = thumbs(&o);
    fs::create_dir(&t).unwrap();
    symlink(away.join("bilde.jpg"), o.join("photo_02.jpg")).unwrap();
    write(&o, "photo_03.jpg", large("JPG03"));
    symlink(away.join("kopi.jpg"), t.join("photo_03.jpg.jpg")).unwrap();
    symlink(away.join("kopi.jpg"), t.join("photo_04.jpg.jpg")).unwrap();
    let linked = f.dir.path().join("utenfor-mote");
    write(&linked, "photo_01.jpg", large("LINK1"));
    symlink(&linked, f.events.join("lenket_2026-01-09_100000")).unwrap();
    let before = (outside(&f.events), outside(&away), outside(&linked));
    assert_eq!(previews::pass_with(&f.events, &never, &fake), report(0, 0, 0, false));
    assert!(fs::symlink_metadata(thumbs(&d)).unwrap().file_type().is_symlink(), "a .thumbnails that is a link stays a link");
    assert_eq!(names(&away.join("mappe")), Vec::<String>::new(), "nothing written where the link points");
    assert_eq!(names(&t), ["photo_03.jpg.jpg", "photo_04.jpg.jpg"], "no copy of a picture that is a link; links kept");
    for name in ["photo_03.jpg.jpg", "photo_04.jpg.jpg"] {
        assert!(fs::symlink_metadata(t.join(name)).unwrap().file_type().is_symlink(), "{name}");
    }
    assert!(!linked.join(previews::FOLDER).exists(), "a meeting folder that is a link is never written");
    assert_eq!((outside(&f.events), outside(&away), outside(&linked)), before);
}

#[test]
fn one_bad_picture_is_counted_and_skipped() {
    let f = empty();
    let d = meeting(&f, MEETING);
    for (name, tag) in [
        ("photo_01.jpg", "GOOD1"),
        ("photo_02.jpg", "PANIC"),
        ("photo_03.png", "ERROR"),
        ("photo_04.png", "LIMIT"),
        ("photo_05.jpg", "HUGE_"),
        ("photo_06.jpg", "EXACT"),
        ("photo_07.jpg", "GOOD7"),
    ] {
        write(&d, name, large(tag));
    }
    assert_eq!(previews::pass_with(&f.events, &never, &picky), report(3, 4, 0, false));
    assert_eq!(names(&thumbs(&d)), ["photo_01.jpg.jpg", "photo_06.jpg.jpg", "photo_07.jpg.jpg"], "no copy over 1 MiB, no temp file");
    assert_eq!(fs::read(thumbs(&d).join("photo_06.jpg.jpg")).unwrap().len(), MIB, "exactly 1 MiB is kept");
    assert_eq!(previews::pass_with(&f.events, &never, &picky), report(0, 4, 0, false), "no memory of failures: tried again");
}

#[test]
fn pictures_that_do_not_decode_fail_alone() {
    let f = empty();
    let d = meeting(&f, MEETING);
    write(&d, "photo_01.jpg", vec![0xFFu8; MIB + 1]);
    let mut cut = png(700, 600, true, |x, y| [x as u8, y as u8, 7, 255]);
    cut.truncate(MIB + 100);
    write(&d, "photo_02.png", cut);
    let mut huge = png_header_only(20_000, 20_000, false);
    huge.resize(MIB + 1, 0);
    write(&d, "photo_03.png", huge);
    write(&d, "photo_04.png", png(700, 600, true, |x, y| [x as u8, y as u8, 7, 255]));
    assert_eq!(previews::pass(&f.events, &never), report(1, 3, 0, false));
    let copy = fs::read(thumbs(&d).join("photo_04.png.jpg")).unwrap();
    assert!(copy.len() <= MIB);
    assert_eq!(image::guess_format(&copy).unwrap(), ImageFormat::Jpeg);
    assert_eq!(image::load_from_memory(&copy).unwrap().dimensions(), (700, 600), "never enlarged");
    assert_eq!(names(&thumbs(&d)), ["photo_04.png.jpg"]);
}

#[test]
fn the_pass_stops_when_asked_and_goes_on_next_time() {
    let f = empty();
    let d = meeting(&f, MEETING);
    for i in 1..=3 {
        write(&d, &format!("photo_0{i}.jpg"), large(&format!("JPG0{i}")));
    }
    let o = meeting(&f, OTHER);
    write(&o, "photo_04.png", large("PNG04"));
    assert_eq!(previews::pass_with(&f.events, &|| true, &fake), report(0, 0, 0, true));
    assert!(!thumbs(&d).exists() && !thumbs(&o).exists(), "asked to stop at once: nothing made");
    let asked = Cell::new(0);
    let stop = || {
        asked.set(asked.get() + 1);
        asked.get() > 3
    };
    let first = previews::pass_with(&f.events, &stop, &fake);
    assert!(first.stopped && first.made < 4, "{first:?}");
    let second = previews::pass_with(&f.events, &never, &fake);
    assert_eq!(second, report(4 - first.made, 0, 0, false), "the next pass makes the rest");
    assert_eq!(names(&thumbs(&d)).len() + names(&thumbs(&o)).len(), 4);
}

#[test]
fn after_a_job_the_pass_gives_way_to_a_waiting_job() {
    let f = empty();
    let d = meeting(&f, MEETING);
    write(&d, "photo_01.png", big_png(5));
    let shared = Shared::new(&f.index, Some(Opened::Created));
    for waiting in [Phase::Scanning, Phase::Rebuilding] {
        shared.lock().phase = waiting;
        assert_eq!(previews::after_job(&f.events, &shared), report(0, 0, 0, true), "{waiting:?}");
        assert!(!thumbs(&d).exists());
    }
    shared.lock().phase = Phase::Idle;
    assert_eq!(previews::after_job(&f.events, &shared), report(1, 0, 0, false));
    assert_eq!(names(&thumbs(&d)), ["photo_01.png.jpg"]);
}

#[test]
fn a_scan_answers_as_before_and_its_copies_follow() {
    let f = empty();
    let d = meeting(&f, MARKED);
    write(&d, "photo_01.png", big_png(9));
    write(&d, "photo_02.png", png(8, 8, false, |_, _| [1, 2, 3, 255]));
    let before = outside(&f.events);
    let mut h = Helper::start(&f.events, &f.index);
    let answer = h.result(1, "scan", json!({}));
    let mut keys: Vec<&str> = answer.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(keys, ["added", "changed", "changed_during_read", "failed", "ms", "removed", "seen", "unchanged"], "{answer}");
    assert_eq!((answer["seen"].clone(), answer["added"].clone(), answer["failed"].clone()), (json!(1), json!(1), json!(0)));
    let lines = previews_lines(&h, 1);
    assert_eq!(counts(&lines[0]), (1, 0));
    assert_eq!(names(&thumbs(&d)), ["photo_01.png.jpg"], "one copy, no temp file, none for the small picture");
    let copy = fs::read(thumbs(&d).join("photo_01.png.jpg")).unwrap();
    assert_eq!(image::guess_format(&copy).unwrap(), ImageFormat::Jpeg);
    assert_eq!(image::load_from_memory(&copy).unwrap().dimensions(), (640, 640));
    assert_eq!(outside(&f.events), before, "a file outside .thumbnails changed");
    assert_eq!(h.finish(), Some(0));
    let log = h.stderr();
    let scanned = log.find("arvid-index: scan ok ").unwrap_or_else(|| panic!("no scan line:\n{log}"));
    assert!(scanned < log.find("arvid-index: previews ").unwrap(), "the pass runs after the scan's answer:\n{log}");
    let events = f.events.to_string_lossy().into_owned();
    for word in ["zqxmerke", "hyttetur", "photo_", "thumbnails", ".png", ".jpg", events.as_str()] {
        assert!(!log.contains(word), "the log names {word:?}:\n{log}");
    }
}

/// The text of the top-level function that starts with `head` in `source`, up to the next top-level `fn`.
fn top_level_fn<'a>(source: &'a str, head: &str) -> &'a str {
    let start = source.find(head).unwrap_or_else(|| panic!("src/writer.rs has no {head:?}"));
    let body = &source[start + head.len()..];
    let end = ["\nfn ", "\npub fn ", "\npub(crate) fn "].iter().filter_map(|next| body.find(next)).min().unwrap_or(body.len());
    &source[start..start + head.len() + end]
}

#[test]
fn the_writer_calls_the_pass_only_after_finish_has_answered() {
    // The order cannot be seen from outside: a pass inside `finish`, after `idle()` and before the answer, keeps both
    // log lines in order and the phase idle while each scan's answer waits for the pictures. So this reads the source.
    let source = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/writer.rs")).unwrap();
    let finish = top_level_fn(&source, "\nfn finish(");
    assert!(!finish.contains("previews"), "fn finish names previews, so a scan's answer would wait for the pass:\n{finish}");
    let run = top_level_fn(&source, "\npub fn run(");
    let calls = run.matches("previews::after_job(").count();
    assert_eq!(calls, 1, "run holds {calls} calls of previews::after_job(, not exactly one:\n{run}");
    let last_finish = run.rfind("finish(").unwrap_or_else(|| panic!("run calls no finish(:\n{run}"));
    assert!(run.find("previews::after_job(").unwrap() > last_finish, "previews::after_job( stands before the loop's last finish(:\n{run}");
}

#[test]
fn the_next_scan_and_queries_are_served_while_copies_are_made() {
    let f = four_pictures();
    let mut h = Helper::start(&f.events, &f.index);
    h.result(1, "scan", json!({}));
    let second = h.call(2, "scan", json!({}));
    assert!(second.get("error").is_none(), "the next scan was refused: {second}");
    assert!(h.call(3, "status", json!({})).get("error").is_none());
    let lines = previews_lines(&h, 2);
    let made: usize = lines.iter().map(|l| counts(l).0).sum();
    let failed: usize = lines.iter().map(|l| counts(l).1).sum();
    assert_eq!((made, failed), (4, 0), "one line per pass; the second pass makes what the first left:\n{lines:?}");
    for id in [MARKED, MARKED_TOO] {
        assert_eq!(names(&thumbs(&f.folder(id))), ["photo_01.png.jpg", "photo_02.png.jpg"], "{id}");
    }
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn closing_stdin_after_a_scan_ends_the_helper_and_the_next_pass_finishes() {
    let f = four_pictures();
    let mut h = Helper::start(&f.events, &f.index);
    h.result(1, "scan", json!({}));
    assert_eq!(h.finish(), Some(0), "the end of stdin ends the helper, pass or not");
    let t = thumbs(&f.folder(MARKED));
    fs::create_dir_all(&t).unwrap();
    fs::write(t.join("photo_01.png.jpg.tmp"), b"a write cut short").unwrap();
    let mut h = Helper::start(&f.events, &f.index);
    h.result(1, "scan", json!({}));
    assert_eq!(counts(&previews_lines(&h, 1)[0]).1, 0);
    for id in [MARKED, MARKED_TOO] {
        assert_eq!(names(&thumbs(&f.folder(id))), ["photo_01.png.jpg", "photo_02.png.jpg"], "{id}: every copy, no temp file");
    }
    assert_eq!(h.finish(), Some(0));
}

#[cfg(windows)]
#[test]
fn the_thumbnails_folder_is_hidden_on_windows() {
    use std::os::windows::fs::MetadataExt;
    let f = empty();
    let d = meeting(&f, MEETING);
    write(&d, "photo_01.jpg", large("JPG01"));
    assert_eq!(previews::pass_with(&f.events, &never, &fake), report(1, 0, 0, false));
    let attributes = fs::metadata(thumbs(&d)).unwrap().file_attributes();
    assert_ne!(attributes & 0x2, 0, "FILE_ATTRIBUTE_HIDDEN on .thumbnails");
}

#[cfg(unix)]
#[test]
fn the_pass_never_writes_through_a_temp_name_that_is_a_link() {
    use std::os::unix::fs::symlink;
    let f = empty();
    let away = f.dir.path().join("utenfor");
    fs::create_dir_all(&away).unwrap();
    fs::write(away.join("kopi.jpg"), b"outside").unwrap();
    let d = meeting(&f, MEETING);
    write(&d, "photo_01.jpg", large("JPG01"));
    write(&d, "photo_02.jpg", large("JPG02"));
    let t = thumbs(&d);
    fs::create_dir(&t).unwrap();
    symlink(away.join("kopi.jpg"), t.join("photo_01.jpg.jpg.tmp")).unwrap();
    symlink(away.join("ny.jpg"), t.join("photo_02.jpg.jpg.tmp")).unwrap();
    let before = outside(&away);
    let r = previews::pass_with(&f.events, &never, &fake);
    assert_eq!(outside(&away), before, "a write went through a link in .thumbnails: {r:?}");
    assert_eq!((r.made, r.removed, r.stopped), (0, 0, false), "{r:?}");
    for name in ["photo_01.jpg.jpg.tmp", "photo_02.jpg.jpg.tmp"] {
        assert!(fs::symlink_metadata(t.join(name)).unwrap().file_type().is_symlink(), "{name}: a link is left alone");
    }
    assert_eq!(names(&t), ["photo_01.jpg.jpg.tmp", "photo_02.jpg.jpg.tmp"], "no copy made through a link");
}

#[test]
fn the_pass_keeps_a_temp_name_that_is_not_its_own() {
    let f = empty();
    let d = meeting(&f, MEETING);
    let t = thumbs(&d);
    for name in ["notes.jpg.tmp", "photo_x3.png.jpg.tmp", "photo_07.gif.jpg.tmp"] {
        write(&t, name, b"someone else's");
    }
    assert_eq!(previews::pass_with(&f.events, &never, &fake), report(0, 0, 0, false));
    assert_eq!(names(&t), ["notes.jpg.tmp", "photo_07.gif.jpg.tmp", "photo_x3.png.jpg.tmp"], "only its own temp names go");
}
