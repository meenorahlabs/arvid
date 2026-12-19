//! The team link: `arvid://connect-team?vendor=<kind>&…` (`arvid-staging://` for Arvid Staging) carries the team
//! file's values as named query parts, so an IT person can send a link instead of a file. The kinds of storage a link
//! can name, and each kind's parts, are one table in `team/link.rs`. Arvid reads a link strictly into the team file's
//! text, checks that by the team file's own rules and shows the same confirm screen; every refusal is one fixed
//! sentence that never echoes the link. Wired from `lib.rs` as `#[cfg(test)] mod team_link_tests;`.

use crate::identity::{link_scheme, Build, LINK_SCHEMES};
use crate::team::file::{admitted, parse, NewMeetings, TeamFile};
use crate::team::link::{build, cap, file_text, link_of, outer_cap, read, refusal, Kind, Part, ALREADY, KINDS, REFUSED, SAFE, UNKNOWN_KIND};

const TENANT: &str = "22222222-2222-2222-2222-222222222222";
const CLIENT: &str = "33333333-3333-3333-3333-333333333333";
const BOTH: [&str; 2] = ["arvid", "arvid-staging"];

/// The link IT sends: the five parts every link has, in the order the Terraform output prints them, then `tail`.
fn link(scheme: &str, tail: &str) -> String {
    format!("{scheme}://connect-team?vendor=azure&account=acmearvidmeetings&container=meetings&tenantId={TENANT}&clientId={CLIENT}{tail}")
}

fn file(new_meetings: NewMeetings) -> TeamFile {
    TeamFile { account: "acmearvidmeetings".into(), container: "meetings".into(), tenant_id: TENANT.into(), client_id: CLIENT.into(), new_meetings }
}

#[test]
fn a_team_link_reads_into_the_team_file_it_names() {
    let text = file_text(&link("arvid", "&newMeetings=team"), &BOTH).unwrap();
    assert_eq!(parse(&text).unwrap(), file(NewMeetings::Team));
    let doc: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(doc.as_object().unwrap().len(), 1, "one object, team, as in the file");
    assert_eq!(doc["team"].as_object().unwrap().len(), 6, "the six values and nothing else");
    let staging = file_text(&link("arvid-staging", "&newMeetings=private"), &BOTH).unwrap();
    assert_eq!(parse(&staging).unwrap(), file(NewMeetings::Private));
    let shuffled = format!("arvid://connect-team?vendor=azure&newMeetings=team&clientId={CLIENT}&tenantId={TENANT}&container=meetings&account=acmearvidmeetings");
    assert_eq!(parse(&file_text(&shuffled, &BOTH).unwrap()).unwrap(), file(NewMeetings::Team), "after the kind, the parts in any order");
    let upper = link("arvid", "&newMeetings=private").replace(TENANT, "ABCDEF01-2222-3333-4444-555555555555");
    assert_eq!(parse(&file_text(&upper, &BOTH).unwrap()).unwrap().tenant_id, "ABCDEF01-2222-3333-4444-555555555555", "ids in either case, as in the file");
}

#[test]
fn every_link_that_is_not_exactly_a_team_link_is_refused_with_one_sentence_that_echoes_nothing() {
    let good = link("arvid", "&newMeetings=team");
    let refused: Vec<String> = vec![
        String::new(),
        "arvid://".into(),
        "arvid://connect-team".into(),
        "arvid://connect-team?".into(),
        good.replacen("arvid://", "ARVID://", 1),
        good.replacen("arvid://", "arvidx://", 1),
        good.replacen("arvid://", "https://", 1),
        good.replacen("arvid://", "arvid:", 1),
        good.replacen("arvid://", "arvid:///", 1),
        good.replacen("arvid://", "arvid://arvid://", 1),
        good.replacen("connect-team", "Connect-Team", 1),
        good.replacen("connect-team", "other-host", 1),
        good.replacen("connect-team?", "connect-team/?", 1),
        good.replacen("connect-team?", "connect-team/x?", 1),
        good.replacen("connect-team?", "kari@connect-team?", 1),
        good.replacen("connect-team?", "connect-team:443?", 1),
        format!("{good}#part"),
        format!("{good}&"),
        good.replacen("&account", "&&account", 1),
        format!("{good}&account=acmearvidmeetings"),
        format!("{good}&tenantId={TENANT}"),
        format!("{good}&extra=1"),
        good.replacen("vendor=azure", "Vendor=azure", 1),
        good.replacen("vendor=azure&", "", 1),
        good.replacen("&tenantId=", "&tenant=", 1),
        good.replacen("vendor=azure", "vendor", 1),
        good.replacen("vendor=azure", "vendor=", 1),
        good.replacen("vendor=azure", "vendor=azure=azure", 1),
        link("arvid", ""),
        good.replacen("container=meetings", "container=meet--ings", 1),
        good.replacen("acmearvidmeetings", "AcmeArvidMeetings", 1),
        good.replacen("acmearvidmeetings", "acme%61rvidmeetings", 1),
        good.replacen("acmearvidmeetings", "acme%00", 1),
        good.replacen("acmearvidmeetings", "acme\0", 1),
        good.replacen("container=meetings", "container=meet ings", 1),
        good.replacen("container=meetings", "container=meet+ings", 1),
        good.replacen("container=meetings", "container=\"meetings\"", 1),
        good.replacen("container=meetings", "container=meet'ings", 1),
        good.replacen("container=meetings", "container=meet\\ings", 1),
        good.replacen("container=meetings", "container=meet|ings", 1),
        good.replacen("container=meetings", "container=meet;ings", 1),
        good.replacen("container=meetings", "container=m\u{f8}ter", 1),
        good.replacen("container=meetings", "container=../x", 1),
        good.replacen("container=meetings", "container=meetings\n", 1),
        good.replacen("newMeetings=team", "newMeetings=Team", 1),
        good.replacen(TENANT, "common", 1),
        format!(" {good}"),
        format!("{good}\n"),
        format!("{good} {}", link("arvid", "")),
        format!("{good}&{}", "a=".repeat(1000)),
    ];
    assert_eq!(refused.len(), 50);
    for l in &refused {
        assert_eq!(file_text(l, &BOTH), Err(REFUSED), "{l:?}");
    }
    assert_eq!(REFUSED, "This link cannot connect team storage. Ask your IT person for the link again.", "one plain line with a next step, the same for every link");
}

#[test]
fn only_the_schemes_asked_for_are_read_and_a_pasted_link_may_be_either_edition_s() {
    let tail = "&newMeetings=team";
    assert!(file_text(&link("arvid-staging", tail), &["arvid"]).is_err());
    assert!(file_text(&link("arvid", tail), &["arvid-staging"]).is_err());
    assert!(file_text(&link("arvid", tail), &[]).is_err());
    assert!(file_text(&link("arvid", tail), &["arvid"]).is_ok());
    assert_eq!(LINK_SCHEMES, BOTH, "the Paste link box reads production Arvid's and Arvid Staging's links");
}

#[test]
fn the_longest_team_link_is_exactly_the_cap() {
    let longest = format!(
        "arvid-staging://connect-team?vendor=azure&account={}&container={}&tenantId={TENANT}&clientId={CLIENT}&newMeetings=private",
        "a".repeat(24),
        "b".repeat(63)
    );
    assert_eq!(longest.len(), 260);
    assert_eq!(outer_cap(KINDS, &BOTH), 260, "today one kind; its longest link carries Arvid Staging's scheme");
    assert_eq!(cap(&KINDS[0], "arvid"), 252);
    assert!(file_text(&longest, &BOTH).is_ok(), "the cap leaves room for every link the rules allow");
    assert_eq!(file_text(&format!("{longest}&"), &BOTH), Err(REFUSED));
    assert_eq!(file_text(&format!("{longest}\u{f8}"), &BOTH), Err(REFUSED), "a character of two bytes at the cap");
    assert_eq!(file_text(&"a".repeat(1 << 20), &BOTH), Err(REFUSED));
}

#[test]
fn the_check_asks_the_import_s_refusals_first_and_reads_the_link_only_by_the_team_file_s_rules() {
    let src = include_str!("team/commands.rs");
    let at = src.find("pub async fn team_link_check").expect("the command is in commands.rs");
    let body = &src[at..];
    let body = &body[..body.find("\n}\n").expect("the command ends")];
    let admit = body.find("admit(&app)").expect("the import's refusals");
    let read = body.find("link::file_text(").expect("the link is read by the one reader");
    let check = body.find("file::check(").expect("the file's own check answers the preview");
    assert!(admit < read && read < check, "refused before the link is read for the confirm screen, then read, then checked");
    assert!(body[admit..read].contains("link::refusal("), "a refusal of the import goes through the link's own wording");
    assert!(body.contains("identity::LINK_SCHEMES"), "a pasted link may carry either edition's scheme");
    assert!(!body.contains("save"), "the check saves nothing");
}

#[test]
fn copy_link_builds_the_link_that_reads_back_into_the_same_file() {
    let team = file(NewMeetings::Team);
    assert_eq!(link_of(&team, "arvid").unwrap(), link("arvid", "&newMeetings=team"), "the parts in the order the Terraform output prints them");
    assert_eq!(parse(&file_text(&link_of(&team, "arvid").unwrap(), &["arvid"]).unwrap()).unwrap(), team);
    let private = TeamFile { tenant_id: "ABCDEF01-2222-3333-4444-555555555555".into(), ..file(NewMeetings::Private) };
    let staging = link_of(&private, "arvid-staging").unwrap();
    assert!(staging.starts_with("arvid-staging://connect-team?") && staging.ends_with("&newMeetings=private"), "{staging}");
    assert_eq!(parse(&file_text(&staging, &["arvid-staging"]).unwrap()).unwrap(), private);
}

#[test]
fn copy_link_uses_the_saved_file_and_this_build_s_own_scheme_and_the_full_build_has_none() {
    assert_eq!(link_scheme(Build::Open), Some("arvid"));
    assert_eq!(link_scheme(Build::Staging), Some("arvid-staging"));
    assert_eq!(link_scheme(Build::Closed), None, "the full build has no team link");
    for build in [Build::Open, Build::Staging] {
        assert!(LINK_SCHEMES.contains(&link_scheme(build).unwrap()), "a copied link can always be pasted");
    }
    let src = include_str!("team/commands.rs");
    let at = src.find("pub async fn team_link_get").expect("the command is in commands.rs");
    let body = &src[at..];
    let body = &body[..body.find("\n}\n").expect("the command ends")];
    for needed in ["switch::on(", "file::read(", "identity::link_scheme(identity::BUILD)", "link::link_of("] {
        assert!(body.contains(needed), "team_link_get uses {needed}");
    }
    assert!(!body.contains("LINK_SCHEMES"), "a copied link carries this build's own scheme");
}

#[test]
fn a_second_kind_is_one_more_row_read_and_built_with_no_other_change() {
    const MADE_UP: Kind = Kind {
        vendor: "madeup",
        parts: &[
            Part { name: "bucket", chars: "abcdefghijklmnopqrstuvwxyz0123456789-._", longest: 63 },
            Part { name: "project", chars: "abcdefghijklmnopqrstuvwxyz0123456789-", longest: 30 },
        ],
    };
    let kinds = [KINDS[0], MADE_UP];
    let values = vec![("bucket", "acme.meetings".to_string()), ("project", "acme-arvid".to_string())];
    let built = build(&kinds, "arvid", "madeup", &values).expect("built from its row");
    assert_eq!(built, "arvid://connect-team?vendor=madeup&bucket=acme.meetings&project=acme-arvid");
    let doc: serde_json::Value = serde_json::from_str(&read(&kinds, &built, &BOTH).expect("read by its row")).unwrap();
    assert_eq!(doc, serde_json::json!({"team": {"vendor": "madeup", "bucket": "acme.meetings", "project": "acme-arvid"}}));
    assert!(parse(&doc.to_string()).is_err(), "the team file does not know the kind yet");
    assert_eq!(file_text(&built, &BOTH), Err(UNKNOWN_KIND), "this Arvid's own table does not hold it");
    assert_eq!(build(&kinds, "arvid", "madeup", &values[..1]), None, "every part of a row is required");
    assert_eq!(build(&kinds, "arvid", "other", &values), None, "a kind no row names");
    let (kind, azure) = crate::team::file::values(&file(NewMeetings::Team));
    assert_eq!(build(&kinds, "arvid", kind, &azure), link_of(&file(NewMeetings::Team), "arvid"), "the Azure row through the same builder");
    let src = include_str!("team/link.rs").split("#[cfg(test)]").next().unwrap();
    let body = &src[src.find("pub(crate) fn link_of(").expect("link_of")..];
    let body = &body[..body.find("\n}\n").expect("link_of ends")];
    assert!(body.contains("file::values(") && body.contains("build(KINDS"), "Copy link takes the file's values by name and walks the table");
}

#[test]
fn a_kind_this_arvid_does_not_know_gets_its_own_line_and_a_faulty_vendor_part_the_general_one() {
    for scheme in BOTH {
        let other = link(scheme, "&newMeetings=team").replacen("vendor=azure", "vendor=google", 1);
        assert_eq!(file_text(&other, &BOTH), Err(UNKNOWN_KIND), "{other}");
    }
    assert_eq!(UNKNOWN_KIND, "This version of Arvid cannot use this kind of storage yet.");
    assert!(!UNKNOWN_KIND.to_lowercase().contains("google") && !UNKNOWN_KIND.to_lowercase().contains("azure"), "the kind's word is never shown");
    let good = link("arvid", "&newMeetings=team");
    let unknown = good.replacen("vendor=azure", "vendor=google", 1);
    let general: Vec<String> = vec![
        good.replacen("vendor=azure&", "", 1),
        good.replacen("vendor=azure", "vendor=", 1),
        format!("{good}&vendor=azure"),
        format!("{unknown}&vendor=google"),
        good.replacen("vendor=azure", "vendor=Azure", 1),
        unknown.replacen("vendor=google", "vendor=GOOGLE", 1),
        format!("{}&vendor=azure", good.replacen("vendor=azure&", "", 1)),
        format!("{}&vendor=google", unknown.replacen("vendor=google&", "", 1)),
        unknown.replacen("vendor=google", "vendor=goo-gle", 1),
        unknown.replacen("container=meetings", "container=meet%20ings", 1),
        unknown.replacen("container=meetings", "container=meet ings", 1),
        unknown.replacen("container=meetings", "container=m\u{f8}ter", 1),
        unknown.replacen("container=meetings", "container=", 1),
        unknown.replacen("container=meetings", "container=a=b", 1),
        format!("{unknown}&container=meetings"),
        format!("{unknown}&"),
        format!("{unknown}#part"),
        format!("{unknown}&x={}", "a".repeat(outer_cap(KINDS, &BOTH))),
        unknown.replacen("arvid://", "other://", 1),
    ];
    for l in &general {
        assert_eq!(file_text(l, &BOTH), Err(REFUSED), "{l:?}");
    }
}

#[test]
fn every_kind_reads_its_longest_link_exactly_at_its_cap_and_stays_inside_the_safe_alphabet() {
    assert_eq!(SAFE, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._", "no row may bring in %, a space or a quote");
    assert!(!KINDS.is_empty());
    for kind in KINDS {
        assert!(!kind.vendor.is_empty() && kind.vendor.chars().all(|c| c.is_ascii_lowercase()), "{}", kind.vendor);
        assert!(!kind.parts.is_empty());
        for (i, part) in kind.parts.iter().enumerate() {
            assert!(part.name != "vendor" && !part.name.is_empty() && part.name.chars().all(|c| SAFE.contains(c)), "{}", part.name);
            assert!(kind.parts[..i].iter().all(|p| p.name != part.name), "{} twice", part.name);
            assert!(!part.chars.is_empty() && part.chars.chars().all(|c| SAFE.contains(c)), "{}: {} widens the safe alphabet", kind.vendor, part.name);
            assert!(part.longest > 0);
        }
        for scheme in BOTH {
            let values: Vec<(&str, String)> = kind.parts.iter().map(|p| (p.name, p.chars[..1].repeat(p.longest))).collect();
            let parts: String = values.iter().map(|(n, v)| format!("&{n}={v}")).collect();
            let longest = format!("{scheme}://connect-team?vendor={}{parts}", kind.vendor);
            assert_eq!(longest.len(), cap(kind, scheme), "{}: the cap is the row's longest link", kind.vendor);
            assert!(longest.len() <= outer_cap(KINDS, &BOTH));
            let doc: serde_json::Value = serde_json::from_str(&read(KINDS, &longest, &BOTH).unwrap()).unwrap();
            assert_eq!(doc["team"]["vendor"], kind.vendor);
            assert_eq!(doc["team"].as_object().unwrap().len(), kind.parts.len() + 1);
            for (name, value) in &values {
                assert_eq!(doc["team"][*name], value.as_str(), "{name} reads back");
            }
            let last = kind.parts.last().unwrap();
            assert_eq!(read(KINDS, &format!("{longest}{}", &last.chars[..1]), &BOTH), Err(REFUSED), "one byte more");
        }
    }
    let largest = KINDS.iter().flat_map(|k| BOTH.iter().map(move |s| cap(k, s))).max().unwrap();
    assert_eq!(outer_cap(KINDS, &BOTH), largest, "the outer cap is the largest row cap, never a second number");
}

#[test]
fn link_rs_names_a_kind_and_its_parts_only_in_the_table() {
    let prod = include_str!("team/link.rs").split("#[cfg(test)]").next().unwrap();
    let start = prod.find("pub(crate) const KINDS").expect("the one table");
    let end = start + prod[start..].find("];").expect("the table ends");
    let (table, outside) = (&prod[start..end], format!("{}{}", &prod[..start], &prod[end..]));
    for kind in KINDS {
        let mut words = vec![kind.vendor];
        words.extend(kind.parts.iter().map(|p| p.name));
        for word in words {
            let quoted = format!("\"{word}\"");
            assert_eq!(table.matches(&quoted).count(), 1, "{word} once in the table");
            assert!(!outside.contains(&quoted), "link.rs names {word} outside the table");
        }
    }
}

#[test]
fn a_person_already_connected_to_the_storage_a_link_names_is_told_so() {
    let first = admitted(true, false, true).unwrap_err();
    let saved = file(NewMeetings::Team);
    let same = link("arvid-staging", "&newMeetings=team");
    assert_eq!(refusal(first.clone(), &same, &BOTH, Some(&saved)), ALREADY);
    assert_eq!(ALREADY, "You are already connected to this team storage.");
    let other = same.replacen("acmearvidmeetings", "othermeetings", 1);
    assert_eq!(refusal(first.clone(), &other, &BOTH, Some(&saved)), first, "another storage: disconnect first");
    let private = same.replacen("newMeetings=team", "newMeetings=private", 1);
    assert_eq!(refusal(first.clone(), &private, &BOTH, Some(&saved)), first, "other values are another team file");
    assert_eq!(refusal(first.clone(), &same, &BOTH, None), first, "nothing saved");
    assert_eq!(refusal(first.clone(), "arvid://x", &BOTH, Some(&saved)), first, "a link that does not read");
    for other_refusal in [admitted(false, false, true).unwrap_err(), admitted(true, true, true).unwrap_err()] {
        assert_eq!(refusal(other_refusal.clone(), &same, &BOTH, Some(&saved)), other_refusal, "team meetings off, or a meeting running, stays as it is");
    }
}

#[test]
fn copy_link_refuses_a_link_it_cannot_build_and_never_hands_the_sentence_to_the_clipboard() {
    let src = include_str!("team/commands.rs");
    let at = src.find("pub async fn team_link_get").expect("the command is in commands.rs");
    let body = &src[at..];
    let body = &body[..body.find("\n}\n").expect("the command ends")];
    assert!(!body.contains("\"arvid"), "a copied link carries this build's own scheme, never a written one");
    assert!(body.contains("link::REFUSED"), "a link that cannot be built answers the general refusal");
    assert!(!body.contains("unwrap_or"), "a link that cannot be built is a refusal, never text the window copies as the link");
}

#[test]
fn the_reader_never_panics_on_a_character_at_any_byte_and_refuses_every_cut_link() {
    let longest = format!(
        "arvid-staging://connect-team?vendor=azure&account={}&container={}&tenantId={TENANT}&clientId={CLIENT}&newMeetings=private",
        "a".repeat(24),
        "b".repeat(63)
    );
    assert_eq!(longest.len(), 260);
    for good in [link("arvid-staging", "&newMeetings=team"), longest] {
        for cut in 0..=good.len() {
            // A character of two, three and four bytes standing at every byte of the link, inside the cap or across it.
            for wide in ["\u{f8}", "\u{20ac}", "\u{1f600}"] {
                let l = format!("{}{wide}{}", &good[..cut], &good[cut..]);
                assert_eq!(file_text(&l, &BOTH), Err(REFUSED), "{l:?}");
                assert!(read(KINDS, &l, &BOTH).is_err(), "{l:?}");
                let _ = crate::team::link::addressed(&l, "arvid-staging");
                let _ = refusal(admitted(true, false, true).unwrap_err(), &l, &BOTH, Some(&file(NewMeetings::Private)));
            }
            if cut < good.len() {
                assert!(file_text(&good[..cut], &BOTH).is_err(), "cut at {cut}");
            }
        }
        assert!(file_text(&good, &BOTH).is_ok());
    }
}
