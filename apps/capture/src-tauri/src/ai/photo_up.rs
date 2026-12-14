//! Which edge of a JPEG photo is up, and what is done about it. On own-cloud Google the photo prompt is followed by
//! `QUESTION`, which asks the model to begin its answer with a line such as `UP: left`.
//!
//! - `read` takes that line off the answer and gives back the word it named (`top`, `right`, `bottom`, `left`) next to
//!   the text that is left. An answer without such a line is returned whole, and a first line that starts with `UP:`
//!   but has no valid word is removed without a word. The text is cut only at the ends of the line, never at a fixed
//!   byte, because an answer may start with any letter.
//! - `turned_within` makes the upright copy: the pixels of the photo as they are stored, turned clockwise, saved
//!   without an orientation tag at the first quality that keeps the copy within the size limit. The size is read from
//!   the header, so a picture over the limit is never opened.
//! - `describe` is the loop. Look 1 is the photo as it came. If it says the photo is sideways or upside down, a copy is
//!   turned in memory and the same question is asked again, by the whole angle from the photo that was sent. Look 2
//!   saying `top` is used; look 2 saying `bottom` gives a third look, which is used only if it says `top`. Anything
//!   else keeps the first description. The extra looks share 20 seconds, and the photo takes at most 90. Once look 1
//!   has a description, nothing after it can fail the photo; what happened is told in the words of `up`.

use std::io::Cursor;
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use image::codecs::jpeg::{JpegDecoder, JpegEncoder};
use image::{DynamicImage, ImageDecoder};
use tokio::time::{timeout_at, Instant};

use super::google::{self, Config, TokenSource, Transport};
use super::provider::DESCRIBE_BUDGET;
use super::{prompts, AiError, DescribeRequest, Description};

/// The question, the same words as the `question` of `photo_up_cases.json`, which the meeting server also reads.
pub(crate) const QUESTION: &str = "Before the paragraph, write one line on its own: UP: top, UP: right, UP: bottom or UP: left. It names the edge of the image that the top of the subject points to, judged first by its text and digits (the edge the tops of the letters point to), then by how the subject stands. Write UP: top when the image is already upright, or when the subject has no clear top.";

const WORDS: [&str; 4] = ["top", "right", "bottom", "left"];

/// The word of the answer's first line and the text after it. Leading white space is allowed; `UP:`, spaces or tabs
/// and the word are read in any letter case, and the word ends at a character that is no letter (of any alphabet),
/// digit or `_`. After a valid word the marks `. , ; :` that follow at once go, then white space. A first line that
/// starts with `UP:` and has no valid word goes whole, with the white space after it.
pub(super) fn read(answer: &str) -> (Option<&'static str>, &str) {
    let start = answer.trim_start();
    let Some(head) = start.get(..3).filter(|h| h.eq_ignore_ascii_case("UP:")) else {
        return (None, answer);
    };
    let rest = start[head.len()..].trim_start_matches([' ', '\t']);
    let end = rest.find(|c: char| !(c.is_alphanumeric() || c == '_')).unwrap_or(rest.len());
    match WORDS.iter().find(|w| rest[..end].eq_ignore_ascii_case(w)) {
        Some(word) => (Some(*word), rest[end..].trim_start_matches(['.', ',', ';', ':']).trim_start()),
        None => (None, start.find('\n').map_or("", |n| start[n..].trim_start())),
    }
}

/// What the extra looks may take together, counted from the end of look 1.
const EXTRA_LOOKS: Duration = Duration::from_secs(20);
/// What the whole photo may take, counted from the start of look 1.
const WHOLE_PHOTO: Duration = Duration::from_secs(90);
/// The longest side of a picture that is turned.
const MAX_SIDE: u32 = 4096;
const QUALITIES: [u8; 4] = [92, 85, 75, 60];
pub(crate) const MAX_COPY_BYTES: usize = 600 * 1024;

/// The turn went wrong; the caller only needs to know that.
#[derive(Debug)]
pub(crate) struct TurnFailed;

/// The upright copy of `jpeg`, turned `clockwise` (90, 180 or 270) degrees. `Ok(None)` when a side is over 4,096 pixels
/// or no quality gives a copy of at most `max_bytes`. The pixels are turned as they are stored, and the copy has no
/// orientation tag.
pub(crate) fn turned_within(jpeg: &[u8], clockwise: u16, max_bytes: usize) -> Result<Option<Vec<u8>>, TurnFailed> {
    let decoder = JpegDecoder::new(Cursor::new(jpeg)).map_err(|_| TurnFailed)?;
    let (width, height) = decoder.dimensions();
    if width > MAX_SIDE || height > MAX_SIDE {
        return Ok(None);
    }
    let picture = DynamicImage::from_decoder(decoder).map_err(|_| TurnFailed)?;
    let picture = match clockwise {
        90 => picture.rotate90(),
        180 => picture.rotate180(),
        270 => picture.rotate270(),
        _ => return Err(TurnFailed),
    };
    for quality in QUALITIES {
        let mut copy = Vec::new();
        JpegEncoder::new_with_quality(&mut copy, quality).encode_image(&picture).map_err(|_| TurnFailed)?;
        if copy.len() <= max_bytes {
            return Ok(Some(copy));
        }
    }
    Ok(None)
}

pub(crate) fn turned(jpeg: &[u8], clockwise: u16) -> Result<Option<Vec<u8>>, TurnFailed> {
    turned_within(jpeg, clockwise, MAX_COPY_BYTES)
}

/// How far a photo that says this is turned, clockwise, to be upright.
fn angle(word: &str) -> u16 {
    match word {
        "left" => 90,
        "bottom" => 180,
        "right" => 270,
        _ => 0,
    }
}

/// An extra look, as the loop sees it.
enum Look {
    /// The picture is too large, or no copy fits: no look is made and no word is added.
    NoCopy,
    /// The look's word, and its text, which is empty when the answer was only the line.
    Said(&'static str, String),
    /// The look did not happen: `failed` or `timeout`.
    Lost(&'static str),
}

/// One extra look: turn, token and request, all under the one deadline. The turn runs on tokio's blocking pool, which
/// keeps the paused clock of the tests still while it works; a turn that outlives the deadline is left to finish alone.
async fn look<T: Transport, K: TokenSource, F>(
    t: &T,
    k: &K,
    cfg: &Config,
    system: &str,
    user: &str,
    sent: &Option<Arc<Vec<u8>>>,
    clockwise: u16,
    deadline: Instant,
    turn: &F,
) -> Look
where
    F: Fn(&[u8], u16) -> Result<Option<Vec<u8>>, TurnFailed> + Clone + Send + 'static,
{
    if Instant::now() >= deadline {
        return Look::Lost("timeout");
    }
    let work = async {
        let sent = match sent {
            Some(jpeg) => jpeg.clone(),
            None => return Look::Lost("failed"),
        };
        let turn = turn.clone();
        let copy = match tokio::task::spawn_blocking(move || turn(&sent, clockwise)).await {
            Ok(Ok(Some(copy))) => copy,
            Ok(Ok(None)) => return Look::NoCopy,
            _ => return Look::Lost("failed"),
        };
        let body = google::image_body(system, "image/jpeg", &STANDARD.encode(copy), user);
        match google::generate(t, k, cfg, &body, deadline.saturating_duration_since(Instant::now())).await {
            Ok(answer) => {
                let (word, text) = read(&answer);
                Look::Said(word.unwrap_or("none"), text.to_string())
            }
            Err(AiError::Empty) => Look::Said("none", String::new()),
            Err(AiError::Timeout) => Look::Lost("timeout"),
            Err(_) => Look::Lost("failed"),
        }
    };
    timeout_at(deadline, work).await.unwrap_or(Look::Lost("timeout"))
}

/// The description of a JPEG photo on own-cloud Google, read from an upright copy when the first look says it is not.
pub(crate) async fn describe<T: Transport, K: TokenSource, F>(t: &T, k: &K, cfg: &Config, req: &DescribeRequest, turn: F) -> Result<Description, AiError>
where
    F: Fn(&[u8], u16) -> Result<Option<Vec<u8>>, TurnFailed> + Clone + Send + 'static,
{
    let start = Instant::now();
    let (system, user) = prompts::describe(req);
    let system = format!("{system}\n\n{QUESTION}");
    let body = google::image_body(&system, &req.mime, &req.image_base64, &user);
    let answer = google::generate(t, k, cfg, &body, DESCRIBE_BUDGET).await?;
    let (word, text) = read(&answer);
    if text.is_empty() {
        return Err(AiError::Empty);
    }
    let said = |words: &[&str], text: &str, look: u8| Description { text: text.to_string(), up: Some(words.join(",")), look: Some(look) };
    let Some(first) = word.filter(|w| angle(w) != 0) else {
        return Ok(said(&[word.unwrap_or("none")], text, 1));
    };
    let deadline = (Instant::now() + EXTRA_LOOKS).min(start + WHOLE_PHOTO);
    let sent = STANDARD.decode(&req.image_base64).ok().map(Arc::new);
    let (mut words, mut total, mut kept) = (vec![first], angle(first), (text.to_string(), 1));
    for number in 2..=3 {
        if total % 360 == 0 {
            break;
        }
        let (word, text) = match look(t, k, cfg, &system, &user, &sent, total % 360, deadline, &turn).await {
            Look::NoCopy => break,
            Look::Lost(word) => {
                words.push(word);
                break;
            }
            Look::Said(word, text) => (word, text),
        };
        words.push(word);
        if text.is_empty() {
            break;
        }
        if word == "top" {
            kept = (text, number);
        } else if word == "bottom" && number == 2 {
            total += angle(word);
            continue;
        }
        break;
    }
    Ok(said(&words, &kept.0, kept.1))
}
