//! The picture library the index helper is built with: `image`, with JPEG and PNG only, so the helper reads and writes
//! those two formats and no other. GIF, WebP, HEIC and the rest are never decoded; their pictures keep the door's
//! answers as they were.

use image::ImageFormat;

/// The formats `image` was built to read, or to write, by their names, sorted.
fn enabled(read: bool) -> Vec<String> {
    let mut names: Vec<String> = ImageFormat::all()
        .filter(|f| if read { f.reading_enabled() } else { f.writing_enabled() })
        .map(|f| format!("{f:?}"))
        .collect();
    names.sort();
    names
}

#[test]
fn the_picture_library_reads_and_writes_jpeg_and_png_only() {
    assert_eq!(enabled(true), ["Jpeg", "Png"], "the formats the helper can read");
    assert_eq!(enabled(false), ["Jpeg", "Png"], "the formats the helper can write");
}
