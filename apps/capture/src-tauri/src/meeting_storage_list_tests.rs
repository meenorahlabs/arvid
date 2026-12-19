//! The storage's list answer, read by hand: the answers saved from a real storage (made-up names; a byte-order mark,
//! the declaration, all on one line), the same answer in the other legal forms, every character reference, and
//! everything the reader does not know stopping the pass with a code, so nothing is deleted on a misread answer.
//! Wired from `lib.rs` as `#[cfg(test)] mod meeting_storage_list_tests;`.

use crate::meeting_storage::list::{read_page, Listed, Page, MAX_DEPTH, MAX_PAGE_BYTES};

const BOM: &[u8] = b"\xEF\xBB\xBF";
const PAGE_1: &str = include_str!("meeting_storage/fixtures/list-blobs/page-1.xml");
const PAGE_2: &str = include_str!("meeting_storage/fixtures/list-blobs/page-2.xml");
const PAGE_3: &str = include_str!("meeting_storage/fixtures/list-blobs/page-3.xml");
const PREFIX_PER: &str = include_str!("meeting_storage/fixtures/list-blobs/prefix-per.xml");
const DELIMITER: &str = include_str!("meeting_storage/fixtures/list-blobs/delimiter.xml");
const AFTER_DELETE: &str = include_str!("meeting_storage/fixtures/list-blobs/after-delete.xml");
const REFUSED: &str = include_str!("meeting_storage/fixtures/list-blobs/refused-403.xml");
const NEXT_1: &str = "2!144!MDAwMDYyIWFubmEuYmVyZ0BleGFtcGxlLmNvbS9jYXB0dXJlXzIwMjYtMTItMTZfMTAxNTAwL3RyYW5zY3JpcHQudHh0ITAwMDAyOCE5OTk5LTEyLTMxVDIzOjU5OjU5Ljk5OTk5OTlaIQ--";
const NEXT_2: &str = "2!124!MDAwMDQ4IXBlci5vbHNlbkBleGFtcGxlLmNvbS9SJkQgJ2tpY2tvZmYnL21lZXRpbmcuanNvbiEwMDAwMjghOTk5OS0xMi0zMVQyMzo1OTo1OS45OTk5OTk5WiE-";

/// The fixture as the storage sent it. The file is kept without the byte-order mark (an invisible character is easily
/// lost from a text file) and ends with one line break the storage never sent: put the one back, take the other off.
fn sent(text: &str) -> Vec<u8> {
    let body = text.strip_suffix('\n').expect("a fixture ends with one line break");
    [BOM, body.as_bytes()].concat()
}
fn bare(text: &str) -> String {
    text.strip_suffix('\n').expect("a fixture ends with one line break").to_string()
}
fn names(p: &Page) -> Vec<&str> {
    p.blobs.iter().map(|b| b.name.as_str()).collect()
}
fn code(body: &[u8]) -> &'static str {
    match read_page(body) {
        Ok(p) => panic!("read as a page: {:?}", names(&p)),
        Err(e) => e.code,
    }
}
const HEAD: &str = r#"<?xml version="1.0" encoding="utf-8"?><EnumerationResults ServiceEndpoint="https://acmearvidmeetings.blob.core.windows.net/" ContainerName="meetings"><Blobs>"#;
const END: &str = "<NextMarker />";
fn page(blobs: &str, tail: &str) -> Vec<u8> {
    format!("{HEAD}{blobs}</Blobs>{tail}</EnumerationResults>").into_bytes()
}
fn blob(name: &str) -> String {
    format!("<Blob><Name>{name}</Name><Properties><Content-Length>6</Content-Length><Content-MD5>Xo/5v1W6NQgZnSLphBKb5g==</Content-MD5></Properties><OrMetadata /></Blob>")
}
fn one(body: &[u8]) -> String {
    let p = read_page(body).unwrap();
    assert_eq!(p.blobs.len(), 1, "{:?}", names(&p));
    p.blobs[0].name.clone()
}

#[test]
fn the_saved_answers_read_as_the_storage_sent_them() {
    let p = read_page(&sent(PAGE_1)).unwrap();
    assert_eq!(names(&p), ["anna.berg@example.com/Budget review 2026/notes.txt", "anna.berg@example.com/capture_2026-12-16_101500/meeting.json"]);
    assert_eq!(p.blobs[0], Listed { name: "anna.berg@example.com/Budget review 2026/notes.txt".into(), md5: Some("Xo/5v1W6NQgZnSLphBKb5g==".into()), len: Some(6) });
    assert_eq!((p.next.as_deref(), p.encoded_skipped), (Some(NEXT_1), 0));
    let p = read_page(&sent(PAGE_2)).unwrap();
    assert_eq!(names(&p), ["anna.berg@example.com/capture_2026-12-16_101500/transcript.txt", "per.olsen@example.com/Møte med Ås/summary_no.txt"], "ø and Å come raw");
    assert_eq!(p.next.as_deref(), Some(NEXT_2));
    let p = read_page(&sent(PAGE_3)).unwrap();
    assert_eq!(names(&p), ["per.olsen@example.com/R&D 'kickoff'/meeting.json", "per.olsen@example.com/R&D 'kickoff'/storage-sync.json"], "&amp; decoded, the apostrophe raw");
    assert_eq!(p.next, None, "<NextMarker /> on the last page");
    let p = read_page(&sent(PREFIX_PER)).unwrap();
    assert_eq!(names(&p).len(), 3);
    assert!(names(&p).iter().all(|n| n.starts_with("per.olsen@example.com/")));
    let p = read_page(&sent(DELIMITER)).unwrap();
    assert_eq!((p.blobs.len(), p.next.as_deref()), (0, None), "a BlobPrefix is not a blob");
    let p = read_page(&sent(AFTER_DELETE)).unwrap();
    assert_eq!((p.blobs.len(), p.next.as_deref()), (0, None), "<Blobs /> is an empty list");
}

#[test]
fn a_body_without_the_byte_order_mark_or_the_declaration_and_a_pretty_printed_one_read_the_same() {
    let want = read_page(&sent(PAGE_1)).unwrap();
    let text = bare(PAGE_1);
    assert_eq!(read_page(text.as_bytes()).unwrap(), want, "no byte-order mark");
    let undeclared = text.replacen(r#"<?xml version="1.0" encoding="utf-8"?>"#, "", 1);
    assert_eq!(read_page(undeclared.as_bytes()).unwrap(), want, "no declaration");
    let pretty = text
        .replace("><", ">\n    <")
        .replace(r#"ContainerName="meetings""#, "ContainerName='meetings'")
        .replace("<OrMetadata />", "<OrMetadata/>");
    assert_eq!(read_page(&[BOM, pretty.as_bytes()].concat()).unwrap(), want, "line breaks and spaces between tags, single quotes, <x/>");
    assert_eq!(read_page(pretty.replace('\n', "\r\n").as_bytes()).unwrap(), want, "Windows line breaks");
}

#[test]
fn every_character_reference_is_decoded_and_a_bad_one_stops_the_pass() {
    assert_eq!(one(&page(&blob("a&lt;b&gt;c&quot;d&apos;e&amp;f&#65;&#x42;&#xe5;&#9;g"), END)), "a<b>c\"d'e&fABå\tg");
    for bad in ["&bogus;", "&amp", "&", "& amp;", "&#;", "&#x;", "&#12a;", "&#X43;", "&#0;", "&#1;", "&#xD800;", "&#x110000;", "&#99999999999;"] {
        assert_eq!(code(&page(&blob(&format!("a{bad}b")), END)), "bad_reference", "{bad}");
    }
}

#[test]
fn a_name_counts_only_as_a_direct_child_of_a_blob_and_its_md5_and_length_only_from_its_properties() {
    let nested = "<Blob><Metadata><Name>planted</Name><Content-MD5>WRONG</Content-MD5></Metadata><Name>real</Name><Properties><Etag>0x1</Etag><Extra><Content-MD5>WRONG</Content-MD5><Content-Length>99</Content-Length></Extra><Content-Length>6</Content-Length><Content-MD5>Xo/5v1W6NQgZnSLphBKb5g==</Content-MD5></Properties><OrMetadata /></Blob>";
    let p = read_page(&page(nested, END)).unwrap();
    assert_eq!(p.blobs, [Listed { name: "real".into(), md5: Some("Xo/5v1W6NQgZnSLphBKb5g==".into()), len: Some(6) }]);
    let plain = read_page(&page("<Blob><Name>no-properties</Name></Blob>", END)).unwrap();
    assert_eq!(plain.blobs, [Listed { name: "no-properties".into(), md5: None, len: None }]);
    assert_eq!(code(&page("<Blob><Properties /></Blob>", END)), "unknown", "a blob without a name");
    assert_eq!(code(&page("<Blob><Name>a</Name><Name>b</Name></Blob>", END)), "unknown", "two names");
    assert_eq!(code(&page("<Blob><Name><b>x</b></Name></Blob>", END)), "unknown", "an element inside a name");
    assert_eq!(code(&page("<Thing><Name>x</Name></Thing>", END)), "unknown", "an unknown element where a blob is expected");
    assert_eq!(code(&page("<Blob><Name>a</Name><Properties><Content-Length>six</Content-Length></Properties></Blob>", END)), "unknown", "a length that is not a number");
    assert_eq!(code(format!("{HEAD}</Blobs><Surprise /><NextMarker /></EnumerationResults>").as_bytes()), "unknown", "an element the list answer does not have");
}

#[test]
fn an_encoded_name_is_skipped_and_counted() {
    let blobs = [
        blob("kept"),
        r#"<Blob><Name Encoded="true">a%00b</Name><Properties /></Blob>"#.to_string(),
        "<Blob><Name Encoded='true'>c%01d</Name></Blob>".to_string(),
        r#"<Blob><Name Encoded="false">plain</Name></Blob>"#.to_string(),
    ]
    .concat();
    let p = read_page(&page(&blobs, END)).unwrap();
    assert_eq!((names(&p), p.encoded_skipped), (vec!["kept", "plain"], 2));
}

#[test]
fn an_empty_next_marker_ends_the_listing_only_after_the_closing_tag() {
    for tail in ["<NextMarker />", "<NextMarker/>", "<NextMarker></NextMarker>", ""] {
        assert_eq!(read_page(&page(&blob("a"), tail)).unwrap().next, None, "{tail:?}");
        let cut = format!("{HEAD}{}</Blobs>{tail}", blob("a"));
        assert_eq!(code(cut.as_bytes()), "cut", "{tail:?} without </EnumerationResults>");
    }
    assert_eq!(read_page(&page(&blob("a"), "<NextMarker>2!8!YWJj</NextMarker>")).unwrap().next.as_deref(), Some("2!8!YWJj"));
    assert_eq!(read_page(&page(&blob("a"), "<NextMarker>a&amp;b</NextMarker>")).unwrap().next.as_deref(), Some("a&b"), "decoded like any text");
    assert_eq!(code(&page(&blob("a"), "<NextMarker>a</NextMarker><NextMarker>b</NextMarker>")), "unknown", "two markers");
}

#[test]
fn every_cut_of_a_saved_answer_stops_the_pass() {
    for text in [PAGE_1, PAGE_3, AFTER_DELETE] {
        let full = sent(text);
        for n in 0..full.len() {
            assert!(read_page(&full[..n]).is_err(), "a body cut after {n} of {} bytes was read as a page", full.len());
        }
        assert!(read_page(&full).is_ok());
    }
}

#[test]
fn a_broken_tag_a_declaration_of_its_own_or_a_second_root_stops_the_pass() {
    for (blobs, want) in [
        ("<Blob><Name>a</Nam></Blob>", "bad_tag"),
        ("<Blob <Name>a</Name></Blob>", "bad_tag"),
        ("<Blob><Name Encoded=true>a</Name></Blob>", "bad_tag"),
        ("<Blob><Name>a<b</Name></Blob>", "bad_tag"),
        ("<!-- a note --><Blob><Name>a</Name></Blob>", "unknown"),
        ("<Blob><Name><![CDATA[a]]></Name></Blob>", "unknown"),
        (r#"<?xml version="1.0"?><Blob><Name>a</Name></Blob>"#, "unknown"),
    ] {
        assert_eq!(code(&page(blobs, END)), want, "{blobs}");
    }
    let doctype = format!(r#"<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e "boom">]>{}"#, &HEAD[HEAD.find("<Enumeration").unwrap()..]);
    assert_eq!(code(format!("{doctype}</Blobs>{END}</EnumerationResults>").as_bytes()), "unknown", "no DTD");
    let two = [page(&blob("a"), END), page(&blob("b"), END)].concat();
    assert_eq!(code(&two), "unknown", "a second root");
}

#[test]
fn the_size_bound_holds_at_and_just_over_its_value() {
    assert_eq!(MAX_PAGE_BYTES, 16 * 1024 * 1024);
    let empty = page("", END).len();
    let at = page(&" ".repeat(MAX_PAGE_BYTES - empty), END);
    assert_eq!(at.len(), MAX_PAGE_BYTES);
    assert!(read_page(&at).is_ok());
    let over = page(&" ".repeat(MAX_PAGE_BYTES - empty + 1), END);
    assert_eq!(code(&over), "too_large");
}

#[test]
fn the_nesting_bound_holds_at_and_just_over_its_value() {
    assert_eq!(MAX_DEPTH, 16);
    // EnumerationResults, Blobs, Blob and Properties are four levels.
    let nest = |k: usize| format!("<Blob><Name>a</Name><Properties>{}{}</Properties></Blob>", "<x>".repeat(k), "</x>".repeat(k));
    assert!(read_page(&page(&nest(MAX_DEPTH - 4), END)).is_ok());
    assert_eq!(code(&page(&nest(MAX_DEPTH - 3), END)), "too_deep");
    assert_eq!(code(&page(&nest(100_000), END)), "too_deep", "no stack runs out");
}

#[test]
fn a_refusal_body_or_bytes_that_are_not_utf8_are_not_a_list() {
    assert_eq!(code(&sent(REFUSED)), "not_list", "the storage's 403 body");
    assert_eq!(code(b""), "cut");
    assert_eq!(code(BOM), "cut");
    let mut body = page(&blob("zq"), END);
    let at = body.windows(2).position(|w| w == b"zq").unwrap();
    body[at] = 0xFF;
    assert_eq!(code(&body), "not_utf8");
}

#[test]
fn an_attribute_is_decoded_before_it_is_read_and_a_character_xml_does_not_allow_stops_the_pass() {
    let p = read_page(&page(r#"<Blob><Name Encoded="&#116;rue">a%00b</Name></Blob>"#, END)).unwrap();
    assert_eq!((p.blobs.len(), p.encoded_skipped), (0, 1));
    assert_eq!(code(&page(r#"<Blob><Name Encoded="tr&bogus;ue">a</Name></Blob>"#, END)), "bad_reference");
    assert_eq!(code(&page(r#"<Blob><Name Encoded="TRUE">a</Name></Blob>"#, END)), "unknown");
    assert_eq!(code(&page(r#"<Blob><Name Other="x">a</Name></Blob>"#, END)), "unknown");
    for bad in ["&#xFFFE;", "&#xFFFF;", "&#x1F;", "&#31;"] {
        assert_eq!(code(&page(&blob(&format!("a{bad}b")), END)), "bad_reference", "{bad}");
    }
}

#[test]
fn anything_before_the_root_but_one_declaration_stops_the_pass() {
    let root = &HEAD[HEAD.find("<Enumeration").unwrap()..];
    let decl = r#"<?xml version="1.0" encoding="utf-8"?>"#;
    for before in [
        format!("{decl}{decl}"),
        format!("{decl}<?pi x?>"),
        r#"<?xml-stylesheet href="x"?>"#.to_string(),
        format!(" {decl}"),
        format!("{decl}<!-- a note -->"),
        format!("{decl}<!DOCTYPE EnumerationResults>"),
        format!("{decl}text"),
    ] {
        assert!(read_page(format!("{before}{root}</Blobs>{END}</EnumerationResults>").as_bytes()).is_err(), "{before}");
    }
}

#[test]
fn a_name_anywhere_but_directly_in_a_blob_is_never_a_blob_name() {
    assert_eq!(code(format!("{HEAD}<Name>a</Name></Blobs>{END}</EnumerationResults>").as_bytes()), "unknown", "in Blobs");
    let root = &HEAD[..HEAD.find("<Blobs>").unwrap()];
    assert_eq!(code(format!("{root}<Name>a</Name><Blobs /></EnumerationResults>").as_bytes()), "unknown", "in the root");
    assert_eq!(code(&page("<Blob><Properties><Name>a</Name></Properties></Blob>", END)), "unknown", "only in Properties");
    let p = read_page(&page("<BlobPrefix><Name>kari@example.com/</Name></BlobPrefix>", END)).unwrap();
    assert!(p.blobs.is_empty(), "a BlobPrefix's name is not a blob");
}
