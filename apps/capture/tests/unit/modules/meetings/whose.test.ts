// Whose meetings the Meetings screen asks for and how it names them: `whose` goes with every list and search when it is
// given (always, since the index's own default is the person's own) and never otherwise; a colleague's meeting is one
// whose row says so or whose id is not one plain folder name; who shared a colleague's meeting is their name (trimmed,
// or none) and their email, and nobody for the person's own or for a row without an email; Home's "Updated" time is
// the clock time today, else the day and time. Made-up people only.
import { describe, expect, it } from "vitest";
import { EMPTY_FILTERS, listParams, searchParams } from "@/modules/meetings/lib/params";
import { WHOSE, colleagueOf, fromColleague } from "@/modules/meetings/lib/whose";
import { updatedTime } from "@/modules/meetings/lib/format";

const KARI_ID = "kari@example.com/budget-review_2026-12-18_150000";
const own = { id: "budget-review_2026-12-18_150000", mine: true, recorded_by: null, recorded_by_name: null };
const kari = { id: KARI_ID, mine: false, recorded_by: "kari@example.com", recorded_by_name: "Kari Nordmann" };

describe("whose meetings", () => {
  it("sends whose with every list and search only when it is given, the person's own included", () => {
    expect(WHOSE).toEqual(["mine", "team", "all"]);
    expect(listParams("date", "desc", EMPTY_FILTERS)).toStrictEqual({ limit: 500 });
    expect(listParams("date", "desc", EMPTY_FILTERS, "all")).toStrictEqual({ limit: 500, filters: { whose: "all" } });
    expect(listParams("length", "asc", { ...EMPTY_FILTERS, photos: true }, "team")).toStrictEqual({
      sort: "length", order: "asc", limit: 500, filters: { has_photos: true, whose: "team" },
    });
    expect(searchParams("pricing", "relevance", EMPTY_FILTERS)).toStrictEqual({ q: "pricing" });
    expect(searchParams(" pricing ", "date", EMPTY_FILTERS, "mine")).toStrictEqual({ q: "pricing", sort: "date", filters: { whose: "mine" } });
  });

  it("a colleague's meeting is one its row says is not the person's own, or whose id is not one plain folder name", () => {
    expect(fromColleague(own)).toBe(false);
    expect(fromColleague({ id: own.id })).toBe(false);
    expect(fromColleague(kari)).toBe(true);
    for (const id of [KARI_ID, "a/b", "a\\b", "..", ".", ""]) {
      expect(fromColleague({ id, mine: true }), JSON.stringify(id)).toBe(true);
    }
  });


  it("a colleague's meeting was shared by a name and an email: the name trimmed or none, and nobody for the person's own or a row without an email", () => {
    expect(colleagueOf(kari)).toEqual({ name: "Kari Nordmann", email: "kari@example.com" });
    for (const name of [null, undefined, "", "   "]) {
      expect(colleagueOf({ ...kari, recorded_by_name: name }), JSON.stringify(name)).toEqual({ name: null, email: "kari@example.com" });
    }
    expect(colleagueOf({ ...kari, recorded_by_name: "  Kari Nordmann " })).toEqual({ name: "Kari Nordmann", email: "kari@example.com" });
    expect(colleagueOf(own)).toBeNull();
    expect(colleagueOf({ ...kari, mine: true }), "the person's own").toBeNull();
    expect(colleagueOf({ ...kari, mine: undefined }), "a row without the column reads as the person's own").toBeNull();
    expect(colleagueOf({ ...kari, recorded_by: null }), "no email: nobody, never the name alone").toBeNull();
    expect(colleagueOf({ ...kari, recorded_by: "" }), "no email: nobody, never the name alone").toBeNull();
  });

  it("Updated says the clock time today, and the day and time on any other day", () => {
    const at = new Date(2026, 11, 18, 10, 36).getTime();
    expect(updatedTime(at, new Date(2026, 11, 18, 22, 5).getTime())).toBe("10:36");
    expect(updatedTime(new Date(2026, 11, 18, 0, 0).getTime(), new Date(2026, 11, 18, 23, 59).getTime())).toBe("00:00");
    expect(updatedTime(at, new Date(2026, 11, 19, 0, 1).getTime())).toBe("2026-12-18 10:36");
    expect(updatedTime(at, new Date(2027, 11, 18, 10, 40).getTime()), "the same date a year on").toBe("2026-12-18 10:36");
  });
});
