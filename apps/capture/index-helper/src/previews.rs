//! The smaller copies of large pictures. For each `photo_<digits>.jpg|jpeg|png` file over 1 MiB at the top of a
//! meeting folder, a JPEG of at most 1600 pixels on its long side goes into that folder's `.thumbnails`, named
//! `<original name>.jpg`. The pass runs on the writer thread right after a scan or rebuild has answered, gives way to
//! the next job, writes only inside `.thumbnails` and only names of its own forms, and never follows a link.

use std::fs;
use std::io::{Cursor, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::time::Instant;

use image::{DynamicImage, ImageDecoder, ImageError, ImageReader, Limits};

use crate::folder;
use crate::state::{log, Phase, Shared};

pub const FOLDER: &str = ".thumbnails";

/// Only pictures over this many bytes get a copy, and a copy is kept only when it is not over it.
const MIB: u64 = 1_048_576;
const LONG_SIDE: u32 = 1600;
const MAX_SIDE: u32 = 12_000;
const MAX_DECODED: u64 = 256 * 1024 * 1024;
const QUALITY: u8 = 85;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failed {
    Limits,
    Decode,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Report {
    pub made: usize,
    pub failed: usize,
    pub removed: usize,
    pub stopped: bool,
}

fn failed_of(e: &ImageError) -> Failed {
    if matches!(e, ImageError::Limits(_)) {
        Failed::Limits
    } else {
        Failed::Decode
    }
}

/// The guessed format and a decoder that reads its header under the size limits.
fn limited(bytes: &[u8]) -> Result<(image::ImageFormat, impl ImageDecoder + '_), Failed> {
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_DECODED);
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_| Failed::Decode)?;
    let format = reader.format().ok_or(Failed::Decode)?;
    reader.limits(limits);
    let decoder = reader.into_decoder().map_err(|e| failed_of(&e))?;
    Ok((format, decoder))
}

/// The guessed format and the size from the header, under the limits `make` uses; no pixel is decoded.
pub fn fits(bytes: &[u8]) -> Result<(image::ImageFormat, u32, u32), Failed> {
    let (format, decoder) = limited(bytes)?;
    let (w, h) = decoder.dimensions();
    if w > MAX_SIDE || h > MAX_SIDE || decoder.total_bytes() > MAX_DECODED {
        return Err(Failed::Limits);
    }
    Ok((format, w, h))
}

/// One picture's work: decode under the limits, turn it upright, fit it within 1600 pixels, flatten it onto white
/// and encode it as a JPEG.
pub fn make(bytes: &[u8]) -> Result<Vec<u8>, Failed> {
    let (_, mut decoder) = limited(bytes)?;
    let (w, h) = decoder.dimensions();
    if w > MAX_SIDE || h > MAX_SIDE || decoder.total_bytes() > MAX_DECODED {
        return Err(Failed::Limits);
    }
    let orientation = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| failed_of(&e))?;
    img.apply_orientation(orientation);
    if img.width() > LONG_SIDE || img.height() > LONG_SIDE {
        img = img.resize(LONG_SIDE, LONG_SIDE, image::imageops::FilterType::Triangle);
    }
    let rgba = img.to_rgba8();
    let mut flat = image::RgbImage::new(rgba.width(), rgba.height());
    for (x, y, p) in rgba.enumerate_pixels() {
        let a = u32::from(p[3]);
        let mix = |c: u8| ((u32::from(c) * a + 255 * (255 - a) + 127) / 255) as u8;
        flat.put_pixel(x, y, image::Rgb([mix(p[0]), mix(p[1]), mix(p[2])]));
    }
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, QUALITY).encode_image(&flat).map_err(|_| Failed::Decode)?;
    Ok(out)
}

/// `photo_<digits>.<jpg|jpeg|png>`, ASCII case ignored.
fn is_original_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("photo_") else { return false };
    let Some((digits, ext)) = rest.split_once('.') else { return false };
    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) && ["jpg", "jpeg", "png"].iter().any(|e| ext.eq_ignore_ascii_case(e))
}

fn is_file(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_file())
}

/// Removes the pass's own leftovers inside a real `.thumbnails`, then the folder itself when it is empty.
fn clean(meeting: &Path, thumbs: &Path) -> usize {
    let mut removed = 0;
    let Ok(rd) = fs::read_dir(thumbs) else { return 0 };
    for entry in rd.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
        if !is_file(&entry.path()) {
            continue;
        }
        let own = if let Some(p) = name.strip_suffix(".jpg.tmp") {
            is_original_name(p).then_some(true)
        } else {
            name.strip_suffix(".jpg").filter(|p| is_original_name(p)).map(|p| !is_file(&meeting.join(p)))
        };
        if own == Some(true) && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    if fs::read_dir(thumbs).is_ok_and(|mut r| r.next().is_none()) {
        let _ = fs::remove_dir(thumbs);
    }
    removed
}

#[cfg(windows)]
fn hide(p: &Path) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, INVALID_FILE_ATTRIBUTES};
    let wide: Vec<u16> = p.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: `wide` is a NUL-terminated UTF-16 path that lives for both calls.
    unsafe {
        let a = GetFileAttributesW(wide.as_ptr());
        if a != INVALID_FILE_ATTRIBUTES {
            SetFileAttributesW(wide.as_ptr(), a | FILE_ATTRIBUTE_HIDDEN);
        }
    }
}

#[cfg(not(windows))]
fn hide(_p: &Path) {}

/// Writes one copy: `.thumbnails` is made when missing, the bytes go to `<name>.jpg.tmp`, then it is renamed. The
/// temporary file is created only when nothing stands at its name, so it is never written through a link.
fn write_copy(thumbs: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    if fs::symlink_metadata(thumbs).is_err() {
        fs::create_dir(thumbs)?;
        hide(thumbs);
    }
    let tmp = thumbs.join(format!("{name}.jpg.tmp"));
    fs::File::options().write(true).create_new(true).open(&tmp)?.write_all(bytes)?;
    fs::rename(&tmp, thumbs.join(format!("{name}.jpg")))
}

/// Whether the copy already there is current; `None` when the path is a link or a folder (left alone).
fn current(original: &Path, copy: &Path) -> Option<bool> {
    let Ok(m) = fs::symlink_metadata(copy) else { return Some(false) };
    if !m.file_type().is_file() {
        return None;
    }
    let orig = fs::metadata(original).and_then(|m| m.modified());
    Some(matches!((m.modified(), orig), (Ok(c), Ok(o)) if c >= o))
}

/// One meeting folder; `true` when `stop` said so.
fn meeting_pass(
    d: &Path,
    stop: &dyn Fn() -> bool,
    make: &dyn Fn(&[u8]) -> Result<Vec<u8>, Failed>,
    r: &mut Report,
) -> bool {
    let thumbs = d.join(FOLDER);
    match fs::symlink_metadata(&thumbs) {
        Ok(m) if !m.file_type().is_dir() => return false,
        Ok(_) => r.removed += clean(d, &thumbs),
        Err(_) => {}
    }
    let Ok(rd) = fs::read_dir(d) else { return false };
    let mut names: Vec<String> = rd.flatten().filter_map(|e| e.file_name().to_str().map(str::to_string)).filter(|n| is_original_name(n)).collect();
    names.sort();
    for name in names {
        let original = d.join(&name);
        if !fs::symlink_metadata(&original).is_ok_and(|m| m.file_type().is_file() && m.len() > MIB) {
            continue;
        }
        let copy = thumbs.join(format!("{name}.jpg"));
        if current(&original, &copy) != Some(false) {
            continue;
        }
        if stop() {
            r.stopped = true;
            return true;
        }
        let made = fs::read(&original)
            .ok()
            .and_then(|bytes| catch_unwind(AssertUnwindSafe(|| make(&bytes))).ok())
            .and_then(Result::ok)
            .filter(|c| c.len() as u64 <= MIB);
        match made {
            Some(bytes) if write_copy(&thumbs, &name, &bytes).is_ok() => r.made += 1,
            _ => r.failed += 1,
        }
    }
    false
}

/// The pass with the picture work given (the tests' seam).
pub fn pass_with(events: &Path, stop: &dyn Fn() -> bool, make: &dyn Fn(&[u8]) -> Result<Vec<u8>, Failed>) -> Report {
    let mut r = Report::default();
    let Ok(folders) = folder::list_folders(events) else { return r };
    for f in folders {
        if stop() {
            r.stopped = true;
            break;
        }
        if meeting_pass(&events.join(f), stop, make, &mut r) {
            break;
        }
    }
    r
}

pub fn pass(events: &Path, stop: &dyn Fn() -> bool) -> Report {
    pass_with(events, stop, &make)
}

/// The pass after a scan or rebuild has answered: it gives way while a job waits, and leaves one log line.
pub fn after_job(events: &Path, shared: &Shared) -> Report {
    let started = Instant::now();
    let waiting = || matches!(shared.lock().phase, Phase::Scanning | Phase::Rebuilding);
    let r = pass(events, &waiting);
    log(&format!("previews made={} failed={} ms={}", r.made, r.failed, started.elapsed().as_millis()));
    r
}
