// The screen's state as the exact params of the index's list and search: no default is sent, no key carries
// `undefined`, `filters` only when one is set, and an unticked box sends nothing.
import type { Filters, Kind, ListParams, SearchParams } from "./types";
import type { Whose } from "./whose";

export const LIST_LIMIT = 500;
export const TYPING_WAIT_MS = 250;

export type ListSort = "date" | "length" | "images";
export type Order = "desc" | "asc";
export type SearchSort = "relevance" | "date";

export interface FilterState {
  from: string;
  to: string;
  length: "any" | "short" | "medium" | "long";
  photos: boolean;
  screenshots: boolean;
  kind: "any" | Kind;
}

export const EMPTY_FILTERS: FilterState = { from: "", to: "", length: "any", photos: false, screenshots: false, kind: "any" };

/** The local midnight of a "YYYY-MM-DD" day, `plusDays` later; null when the text is not a real day. */
function midnight(day: string, plusDays: number): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(y, mo - 1, d);
  if (check.getFullYear() !== y || check.getMonth() !== mo - 1 || check.getDate() !== d) return null;
  return new Date(y, mo - 1, d + plusDays).getTime();
}

export function toFilters(s: FilterState): Filters | undefined {
  const f: Filters = {};
  const from = midnight(s.from, 0);
  if (from !== null) f.from = from;
  const to = midnight(s.to, 1);
  if (to !== null) f.to = to;
  if (s.length === "short") f.max_length = 899;
  else if (s.length === "medium") { f.min_length = 900; f.max_length = 3599; }
  else if (s.length === "long") f.min_length = 3600;
  if (s.photos) f.has_photos = true;
  if (s.screenshots) f.has_screenshots = true;
  if (s.kind !== "any") f.kind = s.kind;
  return Object.keys(f).length > 0 ? f : undefined;
}

/** `whose`, when given, always goes along (the index's own default is the person's own); without it nothing is sent. */
function withWhose(s: FilterState, whose?: Whose): Filters | undefined {
  if (!whose) return toFilters(s);
  return { ...toFilters(s), whose };
}

export function listParams(sort: ListSort, order: Order, s: FilterState, whose?: Whose): ListParams {
  const p: ListParams = { limit: LIST_LIMIT };
  if (sort !== "date") p.sort = sort;
  if (order !== "desc") p.order = order;
  const filters = withWhose(s, whose);
  if (filters) p.filters = filters;
  return p;
}

export function searchParams(q: string, sort: SearchSort, s: FilterState, whose?: Whose): SearchParams {
  const p: SearchParams = { q: q.trim() };
  if (sort === "date") p.sort = "date";
  const filters = withWhose(s, whose);
  if (filters) p.filters = filters;
  return p;
}
