// A fake of the Meetings screen's client (`IndexClient`, src/modules/meetings/lib/client.ts) for the screen's tests.
// Every method is a vi.fn answering from `answers`, which a test may replace; `hold(method)` makes the NEXT call wait
// until the test settles it (`resolve` / `reject`); `fail(method, err)` makes every later call reject with one of the
// shapes the client hands the screen (`IndexError`, the `ERR` table) until `restore(method)`; `progress(p)` sends an
// `index:progress` event to every listener the screen holds. The shapes are aidxa's Contract's. Made-up meetings and
// people only. Not a test file (vitest's include is *.test.ts(x)); the tests import it.
// Progress follows the helper's rule (aidxa's Contract): `progress` comes only for the folders a scan or rebuild
// reads. A scan with nothing to read sends none (so `scan` here never sends one on its own, as the real helper), one
// changed folder sends exactly {done: 1, total: 1}, a rebuild one per folder ending with done == total. A test that
// wants the events of a scan that reads folders holds the scan and sends them with `progress(p)`.
// Refusals follow the helper's rule as well: `events_unreadable` (ERR.denied, ERR.missing) comes only from `scan` and
// `rebuild`; `meeting` and `lines` read the index only, so no test makes `lines` refuse for a refused folder.
// The switch "Index my meetings" (Task 6): `settings`, `setEnabled` and `openIndexFolder` answer from `answers` like
// the rest; `off()` makes the seven index commands answer `off` (ERR.off) until `on()`; `switched(on)` tells every
// `onSwitch` listener the screen holds what the real client tells it after a change (settings.test.tsx pins that).
import { vi } from "vitest";

/** 12 Nov 2026 08:14:05 UTC and 3 Nov 2026 13:00 UTC. */
export const T0 = Date.UTC(2026, 10, 12, 8, 14, 5);
export const T1 = Date.UTC(2026, 10, 3, 13, 0, 0);

/** The rejections as the client hands them to the screen (readIndexError's shape). */
export const ERR = {
  denied: { code: -32002, message: "events_unreadable", reason: "denied" },
  missing: { code: -32002, message: "events_unreadable", reason: "missing" },
  notFound: { code: -32003, message: "not_found" },
  busy: { code: -32004, message: "busy" },
  unavailable: { code: -32005, message: "unavailable" },
  restarting: { code: -32006, message: "restarting" },
  timeout: { code: -32008, message: "timeout" },
  off: { code: -32010, message: "off" },
  deleteFailed: { code: -32011, message: "delete_failed", file: "meetings.sqlite-wal" },
} as const;

export const FJORDLYS_ID = "customer-call-fjordlys_2026-11-12_081405";
export const WEEKLY_ID = "weekly-with-acme_2026-11-03_130000";

export function row(over: Record<string, unknown> = {}) {
  return {
    id: FJORDLYS_ID, title: "Customer call Fjordlys", date: T0, date_source: "meta", length_s: 2880, ended: true,
    kind: "live", account: false, people: ["Kari Nordmann", "Per Hansen"], photos: 1, screenshots: 2, meta_ok: true, topic: null,
    ...over,
  };
}
export const FJORDLYS = row();
export const WEEKLY = row({ id: WEEKLY_ID, title: "Weekly with Acme", date: T1, length_s: 1860, people: ["Ann Berg"], photos: 0, screenshots: 0 });

/** Rows with the team columns, as the index answers while the team's meetings show: the person's own meeting, and three
 *  colleagues' (made-up people; the storage gave Ola's no name). A colleague's id is `<email>/<folder>`. */
export const KARI_ID = "kari@example.com/budget-review_2026-12-18_150000";
export const OLA_ID = "ola@example.com/standup_2026-12-17_090000";
export const NINA_ID = "nina@example.com/roadmap_2026-12-16_130000";
export const OWN_ROW = row({ mine: true, recorded_by: null, recorded_by_name: null });
export const KARI_ROW = row({
  id: KARI_ID, title: "Budget review", date: Date.UTC(2026, 11, 18, 14, 0), length_s: 1500, people: [], photos: 2, screenshots: 0,
  mine: false, recorded_by: "kari@example.com", recorded_by_name: "Kari Nordmann",
});
export const OLA_ROW = row({
  id: OLA_ID, title: "Standup", date: Date.UTC(2026, 11, 17, 8, 0), length_s: 900, people: [], photos: 0, screenshots: 0,
  mine: false, recorded_by: "ola@example.com", recorded_by_name: null,
});
export const NINA_ROW = row({
  id: NINA_ID, title: "Roadmap", date: Date.UTC(2026, 11, 16, 12, 0), length_s: 3600, people: [], photos: 0, screenshots: 0,
  mine: false, recorded_by: "nina@example.com", recorded_by_name: "Nina",
});

export function status(over: Record<string, unknown> = {}) {
  return {
    state: "idle", version: "0.1.0", index_version: 1, sqlite: "3.54.1", meetings: 2, passages: 40, bytes: 40960,
    opened: "kept", events_read: true, last_scan: null, last_read_at: T0, progress: null,
    unreadable_meetings: 0, unreadable: [],
    settings: { near_share: 0.5, near_min_pieces: 2, near_max: 10, common_floor: 2000, common_share: 0.05 },
    ...over,
  };
}
export function scanned(over: Record<string, unknown> = {}) {
  return { seen: 2, added: 0, changed: 0, removed: 0, unchanged: 2, failed: 0, changed_during_read: 0, ms: 3, ...over };
}

/** The meeting page's five files: their lines and their fingerprints. Line 212 of the transcript holds the hit. */
export const FP: Record<string, string> = {
  "notes.txt": "64-1731400000000000001",
  "summary_en.txt": "80-1731400000000000002",
  "transcript.txt": "9000-1731400000000000003",
  "translated_nb.txt": "70-1731400000000000004",
  "visual.txt": "120-1731400000000000005",
};
const stamp = (i: number) => `[00:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}]`;
export const TRANSCRIPT: string[] = [
  "# Meeting: Customer call Fjordlys",
  "# Participants: Kari Nordmann, Per Hansen",
  "-".repeat(40),
  ...Array.from({ length: 217 }, (_, i) => `${stamp(i)} THEM: line ${i + 4} of the call`),
];
TRANSCRIPT[211] = "[00:14:05] THEM: … the pricing for the second year should …";
export const FILE_LINES: Record<string, string[]> = {
  "notes.txt": ["[00:20:11] Ask about the EU region", "[00:21:00] Send the offer by Friday"],
  "summary_en.txt": ["Fjordlys wants a price for next year.", "", "Kari asks for an offer by Friday."],
  "transcript.txt": TRANSCRIPT,
  "translated_nb.txt": ["[00:14:05] [src 212] … prisen for det andre året bør …"],
  "visual.txt": ["[00:20:00] photo_01.jpg: A whiteboard with three boxes.", "[00:31:10] photo_02.png: Slide ¶ Pricing tiers ¶ Basic 49 / Pro 99"],
};
export function linesOf(file: string, over: Record<string, unknown> = {}) {
  const lines = FILE_LINES[file] ?? [];
  return { file, from: 1, to: lines.length, total: lines.length, lines, fp: FP[file] ?? "0-0", truncated: false, ...over };
}
export function meetingPage(over: Record<string, unknown> = {}) {
  return {
    meeting: FJORDLYS, topic: "Price for next year", references: null, dual: true,
    people: [{ name: "Kari Nordmann", role: "participant" }, { name: "Per Hansen", role: "participant" }],
    files: [
      { name: "notes.txt", source: "notes", lang: null, fp: FP["notes.txt"] },
      { name: "summary_en.txt", source: "summary", lang: "en", fp: FP["summary_en.txt"] },
      { name: "transcript.txt", source: "transcript", lang: null, fp: FP["transcript.txt"] },
      { name: "translated_nb.txt", source: "translation", lang: "nb", fp: FP["translated_nb.txt"] },
      { name: "visual.txt", source: "visual", lang: null, fp: FP["visual.txt"] },
    ],
    ...over,
  };
}
export function hit(over: Record<string, unknown> = {}) {
  return {
    passage: 1, source: "transcript", file: "transcript.txt", lang: null, line_start: 212, line_end: 215, at: "00:14:05",
    speaker: "them", photo: null, visual_kind: null, snippet: "… the \u0002pricing\u0003 for the second year should …",
    fp: FP["transcript.txt"], ...over,
  };
}
export function found(over: Record<string, unknown> = {}) {
  return { hits: [], hit_count: 0, meeting_count: 0, near: [], dropped: [], common_rule: false, settings: { near_share: 0.5, common_floor: 2000 }, ...over };
}

/** The index's part of Settings (aidxb's Contract `IndexSettings`): on, where the index is kept, its size, when it was last read. */
export const LAST_READ = new Date(2026, 10, 24, 14, 5).getTime();
export const INDEX_FOLDER = "/Users/ann/Library/Application Support/Arvid/index";
export function settingsView(over: Record<string, unknown> = {}) {
  return { enabled: true, folder: INDEX_FOLDER, bytes: 4_800_000, last_read_at: LAST_READ, ...over };
}

type Method = "status" | "scan" | "rebuild" | "list" | "search" | "meeting" | "lines" | "settings" | "setEnabled" | "openIndexFolder";
type Fn = ReturnType<typeof vi.fn>;
/** The seven index commands: every one answers `off` while the switch is off (aidxb's Contract). */
const INDEX_METHODS = ["status", "scan", "rebuild", "list", "search", "meeting", "lines"] as const;

export function fakeIndex() {
  const answers: Record<Method, (p?: any) => unknown> = {
    status: () => status(),
    scan: () => scanned(),
    rebuild: () => ({ started: true }),
    list: () => ({ meetings: [FJORDLYS, WEEKLY], total: 2 }),
    search: () => found(),
    meeting: () => meetingPage(),
    lines: (p: { file: string }) => linesOf(p.file),
    settings: () => settingsView(),
    setEnabled: (on: boolean) => settingsView({ enabled: on, bytes: on ? 0 : null, last_read_at: null }),
    openIndexFolder: () => null,
  };
  const listeners = new Set<(p: { done: number; total: number }) => void>();
  const switches = new Set<(on: boolean) => void>();
  const unlistened = vi.fn();
  const answer = (m: Method) => async (p?: unknown) => answers[m](p);
  const client = {
    status: vi.fn(answer("status")),
    scan: vi.fn(answer("scan")),
    rebuild: vi.fn(answer("rebuild")),
    list: vi.fn(answer("list")),
    search: vi.fn(answer("search")),
    meeting: vi.fn(answer("meeting")),
    lines: vi.fn(answer("lines")),
    settings: vi.fn(answer("settings")),
    setEnabled: vi.fn(answer("setEnabled")),
    openIndexFolder: vi.fn(answer("openIndexFolder")),
    onProgress: vi.fn(async (h: (p: { done: number; total: number }) => void) => {
      listeners.add(h);
      return () => {
        listeners.delete(h);
        unlistened();
      };
    }),
    onSwitch: vi.fn((h: (on: boolean) => void) => {
      switches.add(h);
      return () => { switches.delete(h); };
    }),
  };
  /** The next call of `method` waits until the test settles it. */
  function hold(method: Method) {
    const settle: { resolve?: (v: unknown) => void; reject?: (e: unknown) => void } = {};
    (client[method] as Fn).mockImplementationOnce(() => new Promise((resolve, reject) => {
      settle.resolve = resolve;
      settle.reject = reject;
    }));
    return {
      resolve: (v: unknown) => settle.resolve?.(v),
      reject: (e: unknown) => settle.reject?.(e),
      get called() { return settle.resolve !== undefined; },
    };
  }
  function fail(method: Method, err: unknown) {
    (client[method] as Fn).mockImplementation(async () => { throw err; });
  }
  function restore(method: Method) {
    (client[method] as Fn).mockImplementation(answer(method));
  }
  function progress(p: { done: number; total: number }) {
    for (const h of [...listeners]) h(p);
  }
  /** "Index my meetings" changed in Settings: what the client tells its `onSwitch` listeners. */
  function switched(on: boolean) {
    for (const h of [...switches]) h(on);
  }
  /** The switch off: the seven index commands answer `off` until `on()`. */
  function off() {
    for (const m of INDEX_METHODS) fail(m, ERR.off);
  }
  function on() {
    for (const m of INDEX_METHODS) restore(m);
  }
  return { client: client as any, answers, hold, fail, restore, progress, listeners, unlistened, switched, off, on, switches };
}
