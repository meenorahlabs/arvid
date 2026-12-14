// The screen's state to the exact params of aidxa's list_meetings and search (Global Constraint 5): no default is
// sent, no key carries `undefined`, `filters` only when one is set, an unticked box sends nothing (the helper reads
// `false` as "none"), the date range runs from the first day's local midnight to the midnight after the last.
import { describe, expect, it } from "vitest";
import { EMPTY_FILTERS, LIST_LIMIT, TYPING_WAIT_MS, listParams, searchParams, toFilters } from "@/modules/meetings/lib/params";

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();

describe("the params", () => {
  it("the limits: 500 rows, 250 ms after the last key", () => {
    expect(LIST_LIMIT).toBe(500);
    expect(TYPING_WAIT_MS).toBe(250);
  });

  it("nothing set: no filters, and only the limit or the words", () => {
    expect(toFilters(EMPTY_FILTERS)).toBeUndefined();
    expect(listParams("date", "desc", EMPTY_FILTERS)).toStrictEqual({ limit: 500 });
    expect(searchParams("pricing", "relevance", EMPTY_FILTERS)).toStrictEqual({ q: "pricing" });
  });

  it("dates: the first day's local midnight up to the midnight after the last; a value that is not a day is left out", () => {
    expect(toFilters({ ...EMPTY_FILTERS, from: "2026-11-01" })).toStrictEqual({ from: day(2026, 11, 1) });
    expect(toFilters({ ...EMPTY_FILTERS, to: "2026-11-30" })).toStrictEqual({ to: day(2026, 12, 1) });
    expect(toFilters({ ...EMPTY_FILTERS, from: "2026-12-31", to: "2026-12-31" })).toStrictEqual({ from: day(2026, 12, 31), to: day(2027, 1, 1) });
    for (const bad of ["", "nonsense", "2026-13-01", "2026-02-30", "26-11-01"]) {
      expect(toFilters({ ...EMPTY_FILTERS, from: bad, to: bad }), bad).toBeUndefined();
    }
  });

  it("the length bands, the boxes only when ticked, the kind unless any, and never a person", () => {
    expect(toFilters({ ...EMPTY_FILTERS, length: "short" })).toStrictEqual({ max_length: 899 });
    expect(toFilters({ ...EMPTY_FILTERS, length: "medium" })).toStrictEqual({ min_length: 900, max_length: 3599 });
    expect(toFilters({ ...EMPTY_FILTERS, length: "long" })).toStrictEqual({ min_length: 3600 });
    expect(Object.keys(EMPTY_FILTERS).sort()).toStrictEqual(["from", "kind", "length", "photos", "screenshots", "to"]);
    expect(toFilters({ ...EMPTY_FILTERS, person: "Kari" } as typeof EMPTY_FILTERS)).toBeUndefined();
    expect(toFilters({ ...EMPTY_FILTERS, photos: true, screenshots: true })).toStrictEqual({ has_photos: true, has_screenshots: true });
    expect(toFilters({ ...EMPTY_FILTERS, kind: "link" })).toStrictEqual({ kind: "link" });
    expect(toFilters({ ...EMPTY_FILTERS, kind: "any", photos: false, screenshots: false })).toBeUndefined();
  });

  it("the list: sort unless date, order unless desc", () => {
    expect(listParams("length", "asc", EMPTY_FILTERS)).toStrictEqual({ sort: "length", order: "asc", limit: 500 });
    expect(listParams("images", "desc", EMPTY_FILTERS)).toStrictEqual({ sort: "images", limit: 500 });
    expect(listParams("date", "asc", { ...EMPTY_FILTERS, photos: true })).toStrictEqual({ order: "asc", limit: 500, filters: { has_photos: true } });
  });

  it("the search: the words trimmed, the date sort when chosen, the same filters", () => {
    expect(searchParams("  pricing  plan ", "date", { ...EMPTY_FILTERS, photos: true })).toStrictEqual({ q: "pricing  plan", sort: "date", filters: { has_photos: true } });
    expect(searchParams("pricing", "relevance", { ...EMPTY_FILTERS, kind: "upload" })).toStrictEqual({ q: "pricing", filters: { kind: "upload" } });
  });
});
