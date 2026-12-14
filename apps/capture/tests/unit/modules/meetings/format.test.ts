// The screen's words for dates, lengths, languages and kinds (Ruling 20): a date in the app's language, a length in
// minutes or hours through the meetings.length keys, a language named in the app's language, a kind by its key.
// Norwegian is read from the authored nb table (index.ts ships en alone, so makeT("nb") would answer in English).
import { describe, expect, it } from "vitest";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { makeT, type Translate } from "@/shell/services";
import { formatDate, formatLength, indexTime, kindKey, languageName, shownName } from "@/modules/meetings/lib/format";

const T0 = Date.UTC(2026, 10, 12, 8, 14, 5);
type Table = Record<string, string | undefined>;
const tNb = ((key: string, params: Record<string, string | number> = {}) =>
  Object.entries(params).reduce((s, [k, v]) => s.split(`{${k}}`).join(String(v)), (nb as Table)[key] ?? (en as Table)[key] ?? key)) as Translate;
const tEn = makeT("en");

describe("formatDate", () => {
  it("in English: the day, the short month, the year, hours and minutes", () => {
    const s = formatDate(T0, "en", "UTC");
    expect(s).toMatch(/12 Nov 2026/);
    expect(s).toMatch(/08:14/);
  });
  it("in Norwegian", () => {
    const s = formatDate(T0, "nb", "UTC");
    expect(s).toMatch(/12\. nov\.? 2026/);
    expect(s).toMatch(/08:14/);
    expect(s).not.toMatch(/Nov/);
  });
  it("in the zone it is given (the screen gives none: the computer's own)", () => {
    expect(formatDate(T0, "en", "Asia/Tokyo")).toMatch(/17:14/);
  });
});

describe("formatLength", () => {
  it("in English: a dash for none, under a minute, minutes, hours", () => {
    const ROWS: Array<[number | null, string]> = [
      [null, "—"], [0, "under 1 min"], [29, "under 1 min"], [30, "1 min"], [2880, "48 min"], [3569, "59 min"],
      [3570, "1 h"], [3600, "1 h"], [3900, "1 h 5 min"], [7260, "2 h 1 min"],
    ];
    expect(ROWS.map(([s]) => formatLength(s, tEn))).toEqual(ROWS.map(([, w]) => w));
  });
  it("in Norwegian", () => {
    expect([0, 2880, 3600, 3900].map((s) => formatLength(s, tNb))).toEqual(["under 1 min", "48 min", "1 t", "1 t 5 min"]);
  });
});

describe("languageName", () => {
  it("names a summary's or a translation's language in the app's language", () => {
    expect(languageName("nb", "en")).toBe("Norwegian Bokmål");
    expect(languageName("en", "en")).toBe("English");
    expect(languageName("en", "nb")).toBe("engelsk");
  });
  it("gives back a code it cannot read, as it came", () => {
    expect(languageName("not a code", "en")).toBe("not a code");
  });
});

describe("kindKey", () => {
  it("each kind has its key, and the key its words", () => {
    expect([kindKey("live"), kindKey("upload"), kindKey("link")]).toEqual(["meetings.kind.live", "meetings.kind.upload", "meetings.kind.link"]);
    expect([kindKey("live"), kindKey("upload"), kindKey("link")].map((k) => tEn(k))).toEqual(["Live meeting", "Uploaded recording", "From a link"]);
  });
});

describe("shownName", () => {
  it("a meeting called capture shows its topic when it has one", () => {
    expect(shownName({ title: "capture", topic: "Price for next year" })).toBe("Price for next year");
  });
  it("a meeting called capture with no topic shows capture", () => {
    expect(shownName({ title: "capture", topic: null })).toBe("capture");
  });
  it("a meeting called capture with an empty topic shows capture", () => {
    expect(shownName({ title: "capture", topic: "" })).toBe("capture");
  });
  it("a real name wins over the topic", () => {
    expect(shownName({ title: "Weekly with Acme", topic: "Price for next year" })).toBe("Weekly with Acme");
  });
  it("only the exact word counts: a name that starts with or differs in case keeps its name", () => {
    expect(shownName({ title: "Capture plan", topic: "Price for next year" })).toBe("Capture plan");
    expect(shownName({ title: "Capture", topic: "Price for next year" })).toBe("Capture");
  });
});

describe("indexTime", () => {
  it("is the computer's local date and time, zero-padded, 24-hour", () => {
    expect(indexTime(new Date(2026, 10, 24, 14, 5).getTime())).toBe("2026-11-24 14:05");
    expect(indexTime(new Date(2026, 0, 2, 0, 7).getTime())).toBe("2026-01-02 00:07");
    expect(indexTime(new Date(2026, 11, 31, 23, 59, 59).getTime())).toBe("2026-12-31 23:59");
  });

  it("is the computer's own zone's, also on a computer (or a CI runner) whose zone is UTC", () => {
    const was = process.env.TZ;
    process.env.TZ = "Pacific/Auckland";
    try {
      expect(indexTime(Date.UTC(2026, 10, 24, 1, 5))).toBe("2026-11-24 14:05");
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });
});
