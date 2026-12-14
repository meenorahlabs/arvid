//! What the tests against the real services are told, and what they keep. Those tests are ignored by default; what is
//! here needs no network and has ordinary tests. Compiled for tests only.
//!
//! - `AI_SMOKE_LANG`: the language of the clip, one of our codes; not set is Norwegian. A code the service is not sent
//!   is refused: the service would guess the language, and the run would say nothing about the one that was meant.
//! - `AI_SMOKE_LANG_NAME`: the language of the summary by its English name; not set is English.
//! - `AI_SMOKE_TEXT_OUT`: a file for the text that came back; not set keeps nothing. It is emptied at the start, so a
//!   run that fails never leaves the text of the run before.

use std::path::PathBuf;

/// The language of the clip and the code it is sent as. `sent_as` is the service's own `language_code`.
pub(crate) fn lang(set: Option<String>, sent_as: fn(&str) -> Option<&'static str>) -> Result<(String, &'static str), String> {
    let ours = set.unwrap_or_else(|| "no".to_string());
    match sent_as(&ours) {
        Some(theirs) => Ok((ours, theirs)),
        None => Err(format!("AI_SMOKE_LANG: {ours:?} is not a language this service is sent")),
    }
}

/// The name the summary is asked for in. A code is refused: the app never asks in one.
pub(crate) fn lang_name(set: Option<String>) -> Result<String, String> {
    let name = set.unwrap_or_else(|| "English".to_string());
    if name.chars().count() > 3 && name.starts_with(char::is_uppercase) {
        Ok(name)
    } else {
        Err(format!("AI_SMOKE_LANG_NAME: {name:?} is not a language's name, such as German"))
    }
}

pub(crate) struct TextOut(Option<PathBuf>);

impl TextOut {
    /// Empties the file, or makes it.
    pub(crate) fn new(set: Option<String>) -> TextOut {
        let out = TextOut(set.map(PathBuf::from));
        out.text("");
        out
    }

    /// One final on each line.
    pub(crate) fn finals(&self, finals: &[String]) {
        self.text(&finals.iter().map(|f| f.lines().collect::<Vec<_>>().join(" ") + "\n").collect::<String>());
    }

    pub(crate) fn text(&self, text: &str) {
        if let Some(path) = &self.0 {
            std::fs::write(path, text).unwrap_or_else(|e| panic!("AI_SMOKE_TEXT_OUT can't be written: {e}"));
        }
    }
}

mod tests {
    use super::*;

    fn sent_as(ours: &str) -> Option<&'static str> {
        match ours {
            "no" => Some("nb-NO"),
            "de" => Some("de-DE"),
            _ => None,
        }
    }

    #[test]
    fn the_clips_language_is_norwegian_when_not_set_else_the_one_that_is_set() {
        assert_eq!(lang(None, sent_as), Ok(("no".to_string(), "nb-NO")));
        assert_eq!(lang(Some("de".into()), sent_as), Ok(("de".to_string(), "de-DE")));
    }

    #[test]
    fn a_language_the_service_is_not_sent_stops_the_test_and_is_never_guessed() {
        for set in ["", "is", "de-DE", "DE", "nb"] {
            let refused = lang(Some(set.into()), sent_as).unwrap_err();
            assert!(refused.starts_with("AI_SMOKE_LANG: "), "{set:?}: {refused}");
        }
    }

    #[test]
    fn the_summarys_language_is_a_name_and_english_when_not_set() {
        assert_eq!(lang_name(None), Ok("English".to_string()));
        assert_eq!(lang_name(Some("German".into())), Ok("German".to_string()));
        for set in ["", "de", "DE", "No", "german"] {
            assert!(lang_name(Some(set.into())).is_err(), "{set:?}");
        }
    }

    #[test]
    fn the_text_file_is_emptied_at_the_start_and_gets_one_final_on_each_line() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("finals.txt");
        std::fs::write(&path, "the run before").unwrap();
        let read = || std::fs::read_to_string(&path).unwrap();
        let out = TextOut::new(Some(path.to_string_lossy().into_owned()));
        assert_eq!(read(), "");
        out.finals(&["Hyvää päivää.".to_string(), "Two\nlines.".to_string()]);
        assert_eq!(read(), "Hyvää päivää.\nTwo lines.\n");
        out.text("A summary.\n\nDecisions:\n- one");
        assert_eq!(read(), "A summary.\n\nDecisions:\n- one");
        // Not set: nothing is written anywhere.
        let none = TextOut::new(None);
        none.finals(&["x".to_string()]);
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);
    }
}
