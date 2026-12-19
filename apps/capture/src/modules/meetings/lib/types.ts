// The shapes the meetings index answers with, field for field as the helper sends them.
import type { Whose } from "./whose";

export type Kind = "live" | "upload" | "link";

export interface MeetingRow {
  id: string;
  title: string;
  date: number;
  date_source: "meta" | "folder" | "modified";
  length_s: number | null;
  ended: boolean;
  kind: Kind;
  account: boolean;
  people: string[];
  photos: number;
  screenshots: number;
  meta_ok: boolean;
  topic: string | null;
  mine?: boolean;
  recorded_by?: string | null;
  recorded_by_name?: string | null;
}

export interface Filters {
  from?: number;
  to?: number;
  min_length?: number;
  max_length?: number;
  person?: string;
  has_photos?: boolean;
  has_screenshots?: boolean;
  kind?: Kind;
  whose?: Whose;
}

export interface ListParams {
  sort?: "date" | "length" | "images";
  order?: "desc" | "asc";
  filters?: Filters;
  limit?: number;
  offset?: number;
}

export interface ListResult {
  meetings: MeetingRow[];
  total: number;
}

export type Source = "title" | "transcript" | "notes" | "assistant" | "visual" | "summary" | "translation";

export interface Hit {
  passage: number;
  source: Source;
  file: string;
  lang: string | null;
  line_start: number;
  line_end: number;
  at: string | null;
  speaker: string | null;
  photo: string | null;
  visual_kind: string | null;
  snippet: string;
  fp: string | null;
}

export interface HitGroup {
  meeting: MeetingRow;
  passages: Hit[];
  more: number;
}

export interface NearMatch {
  meeting: MeetingRow;
  passage: Hit;
  share: number;
}

export interface SearchParams {
  q: string;
  filters?: Filters;
  sort?: "relevance" | "date";
  limit?: number;
}

export interface SearchResult {
  hits: HitGroup[];
  hit_count: number;
  meeting_count: number;
  near: NearMatch[];
  dropped: string[];
  common_rule: boolean;
  settings: { near_share: number; common_floor: number };
}

export interface MeetingFile {
  name: string;
  source: Exclude<Source, "title">;
  lang: string | null;
  fp: string;
}

export interface MeetingPage {
  meeting: MeetingRow;
  topic: string | null;
  references: string | null;
  dual: boolean;
  people: { name: string; role: string }[];
  files: MeetingFile[];
}

export interface LinesParams {
  id: string;
  file: string;
  from?: number;
  to?: number;
}

export interface Lines {
  file: string;
  from: number;
  to: number;
  total: number;
  lines: string[];
  fp: string;
  truncated: boolean;
}

export interface ScanResult {
  seen: number;
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  failed: number;
  changed_during_read: number;
  ms: number;
}

export interface Progress {
  done: number;
  total: number;
}

export interface IndexStatus {
  state: "idle" | "scanning" | "rebuilding" | "unavailable";
  version: string;
  index_version: number;
  sqlite: string;
  meetings: number;
  passages: number;
  bytes: number;
  opened: string | null;
  events_read: boolean;
  last_scan: null | Record<string, unknown>;
  last_read_at: number | null;
  progress: Progress | null;
  unreadable_meetings: number;
  unreadable: UnreadableFolder[];
  settings: Record<string, number>;
}

/** A meeting folder the helper could not fully read; `code` stays a string so a code added later still type-checks. */
export interface UnreadableFolder { folder: string; code: string; since: number }

export interface IndexError {
  code: number;
  message: string;
  reason?: "missing" | "denied" | "other";
  /** The one plain file name a `delete_failed` refusal names. */
  file?: string;
}

/** The index's part of Settings: on or off, where it is kept, how big it is and when the meetings were last read (null while off or unknown). */
export interface IndexSettings {
  enabled: boolean;
  folder: string;
  bytes: number | null;
  last_read_at: number | null;
}
