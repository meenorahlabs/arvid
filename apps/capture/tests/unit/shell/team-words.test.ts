// The team part's words: plain sentences about who sees the meetings, in English and Norwegian. No vendor name, no
// directory or app id, nothing half-technical, and no word about deleting, restoring or how long anything is kept.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const teamKeys = (table: Record<string, string>) => Object.keys(table).filter((k) => k.startsWith("shell.team."));

describe("the team part's words", () => {
  it("has the same keys in both languages and none of the words we never show", () => {
    expect(teamKeys(en).length).toBe(47);
    expect(teamKeys(nb)).toEqual(teamKeys(en));
    const never = /delet|remov|restor|bring back|recover|30 d|days|slett|gjenopprett|dager|azure|microsoft|entra|blob|container|tenant|directory id|token|guid|json|aadsts|http/i;
    for (const table of [en, nb] as Record<string, string>[]) {
      for (const k of teamKeys(table)) {
        expect(table[k], k).not.toMatch(never);
        expect(table[k], k).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
      }
    }
  });

  it("holds the lines Arvid shows when the storage refuses or the sign-in ended", () => {
    const e = en as Record<string, string>;
    expect(e["shell.team.notLetIn"]).toBe("Your IT person has not given this account access yet");
    expect(e["shell.team.accessEnded"]).toBe("Your company's storage no longer lets this account in");
    expect(e["shell.team.cannotReach"]).toBe("Arvid cannot reach your company's storage right now");
    expect(e["shell.team.signInAgain"]).toBe("Sign in again to keep team meetings up to date");
    expect(e["shell.team.connect"]).toBe("Connect");
    expect(e["shell.team.signIn"]).toBe("Sign in to team storage");
    expect(e["shell.team.disconnectStays"]).toBe("Meetings you shared stay in your company's storage.");
    const n = nb as Record<string, string>;
    expect(n["shell.team.signIn"]).toBe("Logg inn på teamlagringen");
    expect(n["shell.team.signInAgain"]).toBe("Logg inn på nytt for å holde teammøtene oppdatert");
  });

  it("holds the link field's words in both languages, and no word about a team file is left", () => {
    const e = en as Record<string, string>;
    const n = nb as Record<string, string>;
    expect(e["shell.team.intro"]).toBe("Share meetings with your team in your company's storage. Your IT person sends you a link.");
    expect(n["shell.team.intro"]).toBe("Del møter med teamet ditt i bedriftens lagring. IT-ansvarlig sender deg en lenke.");
    expect(e["shell.team.pasteLink"]).toBe("Paste the link from your IT person");
    expect(n["shell.team.pasteLink"]).toBe("Lim inn lenken fra IT-ansvarlig");
    expect(n["shell.team.connect"]).toBe("Koble til");
    for (const gone of ["confirmTeam", "confirmPrivate", "useLink"]) {
      expect(`shell.team.${gone}` in e, gone).toBe(false);
      expect(`shell.team.${gone}` in n, gone).toBe(false);
    }
    for (const table of [e, n]) {
      for (const k of teamKeys(table)) expect(table[k], k).not.toMatch(/team file|teamfil|this file|denne filen/i);
    }
  });

  it("holds the lines about the team's meetings on this computer, plain, in both languages", () => {
    const e = en as Record<string, string>;
    const n = nb as Record<string, string>;
    expect(e["shell.team.fetchedAt"]).toBe("Team meetings on this computer were last updated {time}");
    expect(e["shell.team.notAllFit"]).toBe("Not all of the team's meetings fit on this computer.");
    expect(e["shell.team.indexOff"]).toBe("Team meetings are searched through “Index my meetings”, which is off");
    expect(e["shell.team.areaGone"]).toBe("Team meetings are no longer on this computer.");
    expect(e["shell.team.indexOff"]).toContain(e["meetings.settings.enabled"]);
    expect(n["shell.team.indexOff"], "the switch by its own Norwegian name").toContain(n["meetings.settings.enabled"]);
    expect(n["shell.team.fetchedAt"]).toContain("{time}");
    for (const k of ["fetchedAt", "notAllFit", "indexOff", "areaGone"]) {
      expect(n[`shell.team.${k}`], k).toBeTruthy();
      expect(n[`shell.team.${k}`], k).not.toBe(e[`shell.team.${k}`]);
    }
  });

  it("holds Rust's fixed refusals word for word, so the part can show them in the person's language", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const rust = ["team/commands.rs", "team/file.rs", "team/sign_in.rs", "team/link.rs", "login/browser.rs"]
      .map((f) => readFileSync(resolve(here, "../../../src-tauri/src", f), "utf8"))
      .join("\n");
    const keys = ["refusedAccount", "refusedOtherSignIn", "refusedMeetingSignIn", "refusedMeetingConnect", "refusedDisconnectFirst", "refusedLink", "refusedLinkKind", "refusedAlreadyConnected"];
    for (const k of keys) {
      const english = (en as Record<string, string>)[`shell.team.${k}`];
      expect(english, k).toBeTruthy();
      expect(rust, k).toContain(`"${english}"`);
      expect((nb as Record<string, string>)[`shell.team.${k}`], k).not.toBe(english);
    }
  });

  it("has a key for every fixed sentence Rust answers the team part, so Norwegian Arvid never shows it in English", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const rust = ["team/commands.rs", "team/file.rs", "team/sign_in.rs", "team/disconnect.rs", "team/link.rs", "login/browser.rs"]
      .map((f) => readFileSync(resolve(here, "../../../src-tauri/src", f), "utf8").split("#[cfg(test)]\nmod tests {")[0])
      .join("\n");
    // The reason an ended session keeps on its status; the part shows the "Sign in again" line instead.
    const neverShown = new Set(["Sign in to team storage again"]);
    const keyed = new Set(Object.entries(en).filter(([k]) => k.startsWith("shell.team.refused")).map(([, v]) => v));
    const sentences = [...rust.matchAll(/"([A-Z][a-z]+ [^"\\]*)"/g)].map((m) => m[1]).filter((s) => !neverShown.has(s));
    expect(sentences.length).toBeGreaterThan(10);
    for (const s of sentences) expect(keyed.has(s), s).toBe(true);
  });
});

// The same rule for the words about one meeting: who sees it, nothing about deleting or keeping, no vendor, no id.
const NEVER = /delet|remov|restor|bring back|recover|30 d|days|slett|gjenopprett|fjern|dager|azure|microsoft|entra|blob|container|tenant|directory|token|guid|json|http|upload|sync|server|folder|mappe/i;
function plain(keys: readonly string[]) {
  for (const table of [en, nb] as Record<string, string>[]) {
    for (const k of keys) {
      expect(typeof table[k], k).toBe("string");
      expect(table[k], k).not.toMatch(NEVER);
      expect(table[k], k).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    }
  }
}

describe("the words of the Team / Private line", () => {
  const CAPTURE = ["capture.team.whoSees", "capture.team.team", "capture.team.private", "capture.team.teamHint", "capture.team.privateHint"];
  const CARD = ["shell.detect.whoSees", "shell.detect.team", "shell.detect.private"];

  it("are plain sentences about who sees the meeting, in both languages", () => {
    expect(Object.keys(en).filter((k) => k.startsWith("capture.team."))).toEqual(CAPTURE);
    plain([...CAPTURE, ...CARD]);
    const e = en as Record<string, string>;
    expect(e["capture.team.whoSees"]).toBe("Who sees this meeting");
    expect(e["capture.team.teamHint"]).toBe("Your colleagues can read it after the meeting.");
    expect(e["capture.team.privateHint"]).toBe("Only you can read it. It stays on this computer.");
    expect((nb as Record<string, string>)["capture.team.private"]).toBe("Privat");
    expect(e["shell.detect.whoSees"]).toBe(e["capture.team.whoSees"]);
  });
});

describe("the words of a meeting's page about who sees it", () => {
  const PAGE = [
    "meetings.team.shared", "meetings.team.notYet", "meetings.team.private", "meetings.team.cannotShare", "meetings.team.elsewhere", "meetings.team.waiting",
    "meetings.team.makePrivate", "meetings.team.share", "meetings.team.confirmTitle", "meetings.team.confirmBody", "meetings.team.cancel",
    "meetings.team.notChanged",
  ];

  it("say who sees the meeting in plain sentences, and the question asks before Make private", () => {
    expect(Object.keys(en).filter((k) => k.startsWith("meetings.team."))).toEqual(PAGE);
    plain(PAGE);
    const e = en as Record<string, string>;
    expect(e["meetings.team.confirmTitle"]).toBe("Make this meeting private?");
    expect(e["meetings.team.confirmBody"]).toBe("Your colleagues will no longer see this meeting. What they already read stays with them.");
    expect(e["meetings.team.waiting"]).toBe("Private. Your colleagues stop seeing it once Arvid reaches your company's storage again.");
    expect(e["meetings.team.notYet"]).toBe("Team. Your colleagues can read it once Arvid has copied it to your company's storage.");
    expect(e["meetings.team.makePrivate"]).toBe("Make private");
    expect(e["meetings.team.share"]).toBe("Share with the team");
  });
});

describe("the words of the team's meetings in the Meetings screen and on Home", () => {
  const SCREEN = [
    "meetings.whose.label", "meetings.whose.mine", "meetings.whose.team", "meetings.whose.all", "meetings.whose.sharedBy",
    "meetings.whose.shared", "meetings.whose.countMine", "meetings.whose.countMineOne", "meetings.whose.truncated",
  ];
  const HOME = ["meetings.teamHome.title", "meetings.teamHome.updated", "meetings.teamHome.all", "meetings.teamHome.empty"];

  it("are plain, name who shared a meeting, and carry no new or unread mark, no storage word and no time", () => {
    expect(Object.keys(en).filter((k) => k.startsWith("meetings.whose."))).toEqual(SCREEN);
    expect(Object.keys(en).filter((k) => k.startsWith("meetings.teamHome."))).toEqual(HOME);
    plain([...SCREEN, ...HOME]);
    const e = en as Record<string, string>;
    const n = nb as Record<string, string>;
    expect(["mine", "team", "all"].map((w) => e[`meetings.whose.${w}`])).toEqual(["Mine", "Team", "All"]);
    expect(["mine", "team", "all"].map((w) => n[`meetings.whose.${w}`])).toEqual(["Mine", "Teamets", "Alle"]);
    expect(e["meetings.whose.label"]).toBe("Meetings");
    for (const table of [e, n]) {
      expect(Object.entries(table).filter(([, v]) => /Recorded by|Tatt opp av/.test(v)).map(([k]) => k), "no word says who recorded a meeting").toEqual([]);
    }
    expect(e["meetings.whose.sharedBy"]).toBe("Shared by {who}");
    expect(n["meetings.whose.sharedBy"]).toBe("Delt av {who}");
    expect(e["meetings.whose.shared"]).toBe("Shared");
    expect(n["meetings.whose.shared"]).toBe("Delt");
    expect(e["meetings.team.shared"], "the person's own pill's hover").toBe("Shared with the team");
    expect(n["meetings.team.shared"]).toBe("Delt med teamet");
    for (const table of [e, n]) {
      for (const k of SCREEN) {
        expect(table[k], k).not.toMatch(/storage|lagring|copied|kopiert|sharing|not shared|ikke delt|synk|\{time\}|\d{1,2}:\d{2}/i);
      }
    }
    expect(e["meetings.whose.countMine"]).toBe("{n} of your meetings in the search index");
    expect(e["meetings.whose.truncated"]).toBe("This file is too long to show in full here.");
    expect(e["meetings.teamHome.title"]).toBe("Team meetings");
    expect(e["meetings.teamHome.updated"]).toBe("Updated {time}");
    expect(e["meetings.teamHome.all"]).toBe("See all team meetings →");
    expect(e["meetings.teamHome.empty"]).toBe("No team meetings yet. Meetings your colleagues share show up here.");
    expect(n["meetings.teamHome.title"]).toBe("Teammøter");
    for (const table of [e, n]) {
      for (const k of [...SCREEN, ...HOME]) expect(table[k], k).not.toMatch(/\bnew\b|\bunread\b|\bny\b|\bnye\b|ulest/i);
    }
  });
});

describe("the words of a colleague's photo on their meeting's page", () => {
  const PHOTOS = ["meetings.teamPictures.unavailable"];

  it("say plainly that the photo cannot be shown now, in both languages", () => {
    expect(Object.keys(en).filter((k) => k.startsWith("meetings.teamPictures."))).toEqual(PHOTOS);
    plain(PHOTOS);
    expect((en as Record<string, string>)["meetings.teamPictures.unavailable"]).toBe("Can't be shown right now");
    expect((nb as Record<string, string>)["meetings.teamPictures.unavailable"]).toBe("Kan ikke vises akkurat nå");
    for (const table of [en, nb] as Record<string, string>[]) {
      expect(table["meetings.teamPictures.unavailable"]).not.toMatch(/storage|lagring|sign|logg|offline|nett|error|feil|cache|colleague|kolleg/i);
    }
  });
});
