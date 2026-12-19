import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  derivePhase,
  tailOf,
  notesOf,
  buildSnapshot,
  createSnapshotScheduler,
  isStale,
  elapsedSeconds,
  formatElapsed,
  visualsOf,
  imagesOpen,
  bytesToBase64,
  base64ToBytes,
  encodeVisual,
  decodeVisual,
  readVisualReport,
  formatBytes,
  decodePanelAsk,
  assistsOf,
  sheetEntriesOf,
  PANEL_ASSISTANT_NOTES,
  PANEL_NOTE_HEADING,
  PANEL_NOTE_TEXT,
  PANEL_NOTE_SOURCES,
  PANEL_ASSISTS,
  PANEL_ASK_TEXT_MAX,
  PANEL_TAIL,
  PANEL_NOTES,
  IMAGE_ROW_LINES,
  PANEL_VISUALS,
  PANEL_VISUAL_MAX_BYTES,
  PANEL_VISUAL_MAX_WIRE,
  VISUAL_ACK_TIMEOUT_MS,
  VISUAL_LATE_ACKS_MAX,
  REPORT_ERROR_MAX,
  SNAPSHOT_THROTTLE_MS,
  HEARTBEAT_MS,
  STALE_AFTER_MS,
  type VisualSource,
  type PanelLine,
  type PanelSnapshot,
  type PanelVisualPayload,
  type SnapshotBody,
  type SnapshotInputs,
} from "@/modules/capture/lib/panelBridge";
import type { AssistFrame } from "@/modules/capture/lib/assistFrame";
import type { SheetEntry } from "@/modules/capture/lib/noteSheet";

// Wall-clock base for the faked Date, so sentAt assertions are exact.
const BASE = 1_700_000_000_000;

function line(i: number, extra: Partial<PanelLine> = {}): PanelLine {
  return { kind: "source", text: `line ${i}`, ts: BASE + i, ...extra };
}

// App feeds useCaptions' CaptionEntry[], which is structurally a superset.
interface CaptionEntryLike extends PanelLine {
  id: string;
  sourceIds?: string[];
}

function inputs(over: Partial<SnapshotInputs> = {}): SnapshotInputs {
  return {
    state: "live",
    sawLive: true,
    captionsPhase: "live",
    legStatus: { you: true, them: null },
    degradedLegs: { you: false, them: true, unattributed: false },
    micMuted: false,
    dual: true,
    startedAt: null,
    name: "Standup",
    folderSeed: "meeting_2026-09-04_1200",
    eventId: "evt_1",
    source: { text: "", isFinal: true },
    history: [],
    notes: [],
    visuals: [],
    assistEnabled: false,
    assists: [],
    ...over,
  };
}

// App feeds useAssistFrames' AssistFrame[] — the server's frame, of which only
// four fields may reach the panel (the answer never does).
function assistFrame(i: number, over: Partial<AssistFrame> = {}): AssistFrame {
  return {
    askId: `ask-${i}`, status: "ready", ts: 1_700_000_000 + i, question: `question ${i}`,
    answer: `answer ${i}`, sources: [{ provenance: "meetings/x/y_2026-09-01_1200", file: "transcript.txt" }],
    costUsd: 0.01, queryId: `q${i}`, elapsedMs: 1200, ...over,
  };
}

// App feeds useVisualContext's VisualEntry[] — `takenAt` is a Date there, a
// string on the wire; `model` never travels.
function visualEntry(i: number, over: Partial<VisualEntryLike> = {}): VisualEntryLike {
  return {
    id: `v${i}`, file: `photo_${String(i).padStart(2, "0")}.png`, takenAt: new Date(BASE + i * 1000),
    source: "paste", status: "pending", model: "vision-test", ...over,
  };
}
interface VisualEntryLike {
  id: string; file: string; takenAt: Date; source: VisualSource;
  status: "pending" | "described" | "failed"; text?: string; failure?: "unavailable" | "failed"; model?: string;
}

// App feeds useNotesSave's NoteEntry[] — `at` is a Date there, a string on the wire.
function noteEntry(i: number): { id: string; at: Date; text: string } {
  return { id: `n${i}`, at: new Date(BASE + i * 1000), text: `note ${i}` };
}

function body(name: string): SnapshotBody {
  return {
    v: 1,
    origin: "origin-a",
    phase: "live",
    legStatus: { you: true, them: true },
    degradedLegs: { you: false, them: false, unattributed: false },
    micMuted: false,
    dual: true,
    startedAt: null,
    name,
    eventId: "evt_1",
    interim: null,
    tail: [],
    notes: [],
    visuals: [],
    imagesOpen: true,
    assistEnabled: false,
    assists: [],
  };
}

describe("derivePhase", () => {
  it("maps every relay/captions combination to a panel phase", () => {
    expect(derivePhase({ state: "connecting", sawLive: false, captionsPhase: "live" })).toBe("starting");
    expect(derivePhase({ state: "live", sawLive: false, captionsPhase: "live" })).toBe("starting");
    expect(derivePhase({ state: "live", sawLive: true, captionsPhase: "live" })).toBe("live");
    expect(derivePhase({ state: "reconnecting", sawLive: true, captionsPhase: "live" })).toBe("reconnecting");
    expect(derivePhase({ state: "interrupted", sawLive: true, captionsPhase: "live" })).toBe("interrupted");
    expect(derivePhase({ state: "disconnected", sawLive: true, captionsPhase: "finalizing" })).toBe("finalizing");
    expect(derivePhase({ state: "disconnected", sawLive: true, captionsPhase: "ended" })).toBe("ended");
    expect(derivePhase({ state: "disconnected", sawLive: true, captionsPhase: "live" })).toBe("idle");
  });

  it("treats connecting as starting even if sawLive somehow got set", () => {
    expect(derivePhase({ state: "connecting", sawLive: true, captionsPhase: "live" })).toBe("starting");
  });
});

describe("tailOf", () => {
  it("keeps the last PANEL_TAIL entries in arrival order", () => {
    const history = Array.from({ length: 70 }, (_, i) => line(i));
    const tail = tailOf(history);
    expect(PANEL_TAIL).toBe(60);
    expect(tail).toHaveLength(60);
    expect(tail[0].text).toBe("line 10");
    expect(tail[59].text).toBe("line 69");
  });

  it("returns everything when history is shorter than the tail", () => {
    const history = Array.from({ length: 5 }, (_, i) => line(i));
    const tail = tailOf(history);
    expect(tail).toHaveLength(5);
    expect(tail.map((l) => l.text)).toEqual(["line 0", "line 1", "line 2", "line 3", "line 4"]);
  });

  it("strips extra CaptionEntry fields so the wire shape is exactly PanelLine", () => {
    const entries: CaptionEntryLike[] = [
      { kind: "source", text: "hello", ts: 1, id: "c1", sourceIds: ["s1", "s2"] },
    ];
    const tail = tailOf(entries);
    expect(Object.keys(tail[0]).sort()).toEqual(["kind", "text", "ts"]);
    expect("id" in tail[0]).toBe(false);
    expect("sourceIds" in tail[0]).toBe(false);
    expect(JSON.stringify(tail[0])).not.toContain("sourceIds");
  });

  it("preserves lang and speaker when present", () => {
    const entries: CaptionEntryLike[] = [
      { kind: "translation", text: "hei", ts: 2, lang: "no", speaker: "them", id: "c2" },
    ];
    expect(tailOf(entries)).toEqual([
      { kind: "translation", text: "hei", ts: 2, lang: "no", speaker: "them" },
    ]);
  });

  it("honours an explicit n", () => {
    const history = Array.from({ length: 5 }, (_, i) => line(i));
    expect(tailOf(history, 2).map((l) => l.text)).toEqual(["line 3", "line 4"]);
  });
});

describe("buildSnapshot", () => {
  it("carries a non-final, non-blank source as the interim line", () => {
    const snap = buildSnapshot(
      inputs({ source: { text: "half a sent", isFinal: false, speaker: "you" } }),
      "origin-a",
    );
    expect(snap.interim).toEqual({ text: "half a sent", speaker: "you" });
  });

  it("has no interim when the source is final", () => {
    const snap = buildSnapshot(
      inputs({ source: { text: "a whole sentence", isFinal: true, speaker: "you" } }),
      "origin-a",
    );
    expect(snap.interim).toBeNull();
  });

  it("has no interim when the non-final source is blank", () => {
    const snap = buildSnapshot(inputs({ source: { text: "   ", isFinal: false } }), "origin-a");
    expect(snap.interim).toBeNull();
  });

  it("falls back to folderSeed when the name is blank", () => {
    const snap = buildSnapshot(inputs({ name: "  ", folderSeed: "meeting_seed" }), "origin-a");
    expect(snap.name).toBe("meeting_seed");
  });

  it("trims a real name", () => {
    const snap = buildSnapshot(inputs({ name: " Standup " }), "origin-a");
    expect(snap.name).toBe("Standup");
  });

  it("serialises startedAt as ISO, or null", () => {
    const started = new Date(BASE);
    expect(buildSnapshot(inputs({ startedAt: started }), "origin-a").startedAt).toBe(
      started.toISOString(),
    );
    expect(buildSnapshot(inputs({ startedAt: null }), "origin-a").startedAt).toBeNull();
  });

  it("stamps v, origin, phase and the tail", () => {
    const history: CaptionEntryLike[] = Array.from({ length: 70 }, (_, i) => ({
      ...line(i),
      id: `c${i}`,
    }));
    const snap = buildSnapshot(
      inputs({ state: "reconnecting", sawLive: true, history, eventId: "evt_9", dual: false }),
      "origin-zed",
    );
    expect(snap.v).toBe(1);
    expect(snap.origin).toBe("origin-zed");
    expect(snap.phase).toBe("reconnecting");
    expect(snap.eventId).toBe("evt_9");
    expect(snap.dual).toBe(false);
    expect(snap.legStatus).toEqual({ you: true, them: null });
    expect(snap.degradedLegs).toEqual({ you: false, them: true, unattributed: false });
    expect(snap.tail).toEqual(tailOf(history));
    expect(snap.tail).toHaveLength(60);
  });

  // MEE-227: the panel is the surface a user watches with the main window
  // closed, so a mic the OS has silenced has to reach it. Both values, so the
  // field cannot pass by being hard-coded.
  it("carries micMuted through to the panel", () => {
    expect(buildSnapshot(inputs({ micMuted: true }), "origin-a").micMuted).toBe(true);
    expect(buildSnapshot(inputs({ micMuted: false }), "origin-a").micMuted).toBe(false);
  });

  // The forgotten-field guard the reviewer asked for. Every field the panel
  // renders is defined HERE and nowhere else, and the wire is the only thing
  // between two webviews: a field added to PanelSnapshot but not to
  // buildSnapshot type-checks (the type is Omit<PanelSnapshot,…>, so it
  // fails) — but a field added to SnapshotInputs and read by nothing does
  // not. This list is the receipt. Update it deliberately when the contract
  // grows; do not delete it.
  it("builds EXACTLY the snapshot body's fields — nothing forgotten, nothing extra", () => {
    expect(Object.keys(buildSnapshot(inputs(), "origin-a")).sort()).toEqual([
      "assistEnabled",
      "assistantChosen",
      "assistants",
      "assists",
      "degradedLegs",
      "dual",
      "eventId",
      "hideKey",
      "imagesOpen",
      "interim",
      "legStatus",
      "micMuted",
      "name",
      "notes",
      "origin",
      "phase",
      "screenshotsRead",
      "sheet",
      "startedAt",
      "tail",
      "team",
      "v",
      "visuals",
      "visualsTotal",
    ]);
  });
});

// MEE-236: the panel's Arvid Help tab is state only — what was asked and how
// it fared — never the answer, which is read in the main window.
describe("assistsOf", () => {
  it("projects a frame to EXACTLY askId, status, question, ts — the answer, sources and ledger never travel", () => {
    const out = assistsOf([assistFrame(1)]);
    expect(out).toEqual([{ askId: "ask-1", status: "ready", question: "question 1", ts: 1_700_000_001 }]);
    expect(Object.keys(out[0]).sort()).toEqual(["askId", "question", "status", "ts"]);
    expect(JSON.stringify(out)).not.toContain("answer");
    expect(JSON.stringify(out)).not.toContain("provenance");
  });

  it("omits `question` when the frame has none (the first `looking` of a spoken ask)", () => {
    const out = assistsOf([assistFrame(1, { status: "looking", question: undefined })]);
    expect(out).toEqual([{ askId: "ask-1", status: "looking", ts: 1_700_000_001 }]);
    expect("question" in out[0]).toBe(false);
  });

  it("returns the newest PANEL_ASSISTS first — the last asked at the top", () => {
    expect(PANEL_ASSISTS).toBe(3);
    const frames = Array.from({ length: 5 }, (_, i) => assistFrame(i));
    const out = assistsOf(frames);
    expect(out).toHaveLength(3);
    expect(out.map((a) => a.askId)).toEqual(["ask-4", "ask-3", "ask-2"]);
  });

  it("returns everything, reversed, under the cap; honours an explicit n", () => {
    expect(assistsOf([assistFrame(0), assistFrame(1)]).map((a) => a.askId)).toEqual(["ask-1", "ask-0"]);
    expect(assistsOf([])).toEqual([]);
    expect(assistsOf([assistFrame(0), assistFrame(1), assistFrame(2)], 1).map((a) => a.askId)).toEqual(["ask-2"]);
  });
});

describe("buildSnapshot assists", () => {
  it("carries assistEnabled — both values, so it cannot pass hard-coded", () => {
    expect(buildSnapshot(inputs({ assistEnabled: true }), "origin-a").assistEnabled).toBe(true);
    expect(buildSnapshot(inputs({ assistEnabled: false }), "origin-a").assistEnabled).toBe(false);
  });

  it("carries the assists through assistsOf: newest first, capped, four fields", () => {
    const frames = Array.from({ length: PANEL_ASSISTS + 2 }, (_, i) => assistFrame(i));
    const snap = buildSnapshot(inputs({ assists: frames }), "origin-a");
    expect(snap.assists).toEqual(assistsOf(frames));
    expect(snap.assists).toHaveLength(PANEL_ASSISTS);
    expect(snap.assists[0].askId).toBe(`ask-${PANEL_ASSISTS + 1}`);
    expect(JSON.stringify(snap.assists)).not.toContain("answer");
  });

  it("has an empty assists list when there are none", () => {
    expect(buildSnapshot(inputs(), "origin-a").assists).toEqual([]);
  });

  // "Open in…": the one main chose (main remembers it; the panel only shows it), as a key or null.
  it("carries main's chosen assistant, and none when main has none", () => {
    expect(buildSnapshot(inputs({ assistants: ["claude", "cowork"], assistantChosen: "cowork" }), "origin-a").assistantChosen).toBe("cowork");
    expect(buildSnapshot(inputs(), "origin-a").assistantChosen).toBeNull();
    expect(buildSnapshot(inputs({ assistantChosen: null }), "origin-a").assistantChosen).toBeNull();
  });

  // The sheet's entries main holds for the meeting (every writer's; today the assistants'): the last 20 in the sheet's
  // own order (by time, then the list of writers, then file order; an entry with no time counts as last), which is
  // also their order in the woven sheet, so main and panel cut the same way; each part held to the door's own limits
  // (heading 120, text 800, the sources' one line 910, in code points as the door counts them) and cut with "…" for the
  // panel only; main's own entries stay whole. Null when main holds none or the read answered off.
  const entry = (n: number, minute: number | null, over: Partial<SheetEntry> = {}): SheetEntry => ({
    source: "assistant", key: `assistant:${n}`, at: minute === null ? null : new Date(2026, 11, 17, 10, minute).getTime(),
    precision: "minute", name: "Claude", heading: "Price agreed", text: "Fjordlys pays.", refs: "transcript 10:12", ...over,
  });

  it("carries the sheet's entries main holds as new objects, and null when main holds none or the read answered off", () => {
    const sheet = [entry(0, 14), entry(1, 20, { name: null, refs: null })];
    const snap = buildSnapshot(inputs({ sheet }), "origin-a");
    expect(snap.sheet).toEqual(sheet);
    expect(snap.sheet).not.toBe(sheet);
    expect(snap.sheet![0]).not.toBe(sheet[0]);
    expect(buildSnapshot(inputs({ sheet: [] }), "origin-a").sheet).toEqual([]);
    for (const none of [undefined, null]) expect(buildSnapshot(inputs({ sheet: none }), "origin-a").sheet).toBeNull();
  });

  it("the panel gets the last 20 in the sheet's order, the ones with no time last; not the last 20 of the file", () => {
    expect(PANEL_ASSISTANT_NOTES).toBe(20);
    // In file order the earliest note comes last (a note saved later about an earlier minute), and one part has no time.
    const many = [...Array.from({ length: 19 }, (_, i) => entry(i, 30 + i)), entry(19, null), entry(20, 1)];
    expect(sheetEntriesOf(many).map((e) => e.key)).toEqual([...Array.from({ length: 19 }, (_, i) => `assistant:${i}`), "assistant:19"]);
    expect(sheetEntriesOf(many.slice(0, 20))).toHaveLength(20);
  });

  it("cuts each part after its limit in code points with …, at and just over each limit, and leaves main's entries whole", () => {
    expect([PANEL_NOTE_HEADING, PANEL_NOTE_TEXT, PANEL_NOTE_SOURCES]).toEqual([120, 800, 910]);
    const sized = (h: number, t: number, s: number) => entry(0, 14, { heading: "h".repeat(h), text: "t".repeat(t), refs: "s".repeat(s) });
    const [kept] = sheetEntriesOf([sized(120, 800, 910)]);
    expect([kept.heading, kept.text, kept.refs]).toEqual(["h".repeat(120), "t".repeat(800), "s".repeat(910)]);
    const [cut] = sheetEntriesOf([sized(121, 801, 911)]);
    expect([cut.heading, cut.text, cut.refs]).toEqual([`${"h".repeat(120)}…`, `${"t".repeat(800)}…`, `${"s".repeat(910)}…`]);
    const [wide] = sheetEntriesOf([entry(0, 14, { heading: "🎉".repeat(121), text: "🎉".repeat(800), refs: "🎉".repeat(911) })]);
    expect([Array.from(wide.heading!).length, Array.from(wide.text).length, Array.from(wide.refs!).length]).toEqual([121, 800, 911]);
    expect(wide.heading!.endsWith("🎉…")).toBe(true);
    const whole = sized(500, 2000, 1500);
    sheetEntriesOf([whole]);
    expect([whole.heading, whole.text, whole.refs]).toEqual(["h".repeat(500), "t".repeat(2000), "s".repeat(1500)]);
    expect(sheetEntriesOf([entry(0, 14, { heading: null, refs: null })])[0]).toMatchObject({ heading: null, refs: null });
  });

  it("carries every other field as it is, the two kept for later writers too when a writer sets them", () => {
    const marked: SheetEntry = { ...entry(3, 5, { source: "decision" as SheetEntry["source"], precision: "second", name: null }), transcript: [12, 13], dismissed: true };
    expect(sheetEntriesOf([marked])).toEqual([marked]);
    expect(Object.keys(sheetEntriesOf([entry(0, 14)])[0]).sort()).toEqual(["at", "heading", "key", "name", "precision", "refs", "source", "text"]);
  });

  it("the entries add at most 39,321 characters of JSON to a snapshot, however long the parts in the file", () => {
    const huge = Array.from({ length: 50 }, (_, i) => entry(i, i, { heading: "h".repeat(5000), text: "t".repeat(50_000), refs: "s".repeat(9000) }));
    expect(JSON.stringify(buildSnapshot(inputs({ sheet: huge }), "origin-a").sheet)).toHaveLength(39_321);
  });

  // "Open in…": the keys main offers, as main has them (it offers none outside the recording phases), and none
  // when main gives none. Only keys travel: no label, no message, no meeting text.
  it("carries the offered assistants as keys, and none when main offers none", () => {
    const offered = ["claude", "cowork", "codex"] as const;
    const snap = buildSnapshot(inputs({ assistants: offered }), "origin-a");
    expect(snap.assistants).toEqual(["claude", "cowork", "codex"]);
    expect(snap.assistants).not.toBe(offered);
    expect(buildSnapshot(inputs(), "origin-a").assistants).toEqual([]);
    expect(buildSnapshot(inputs({ assistants: [] }), "origin-a").assistants).toEqual([]);
  });
});

// panel:ask — the panel's tap pair or typed question, on its way to the
// server. The payload is wire data from the other webview: exactly the two
// shapes, or nothing. t0/t1 are epoch ms (Date.now() at the taps).
describe("decodePanelAsk", () => {
  const ID = "3f2b1c4d-9a8e-4f00-b1c2-0d1e2f3a4b5c";

  it("accepts a span ask and returns exactly its fields", () => {
    const out = decodePanelAsk({ askId: ID, mode: "span", t0: 1_700_000_000_000, t1: 1_700_000_004_000, extra: "dropped" });
    expect(out).toEqual({ askId: ID, mode: "span", t0: 1_700_000_000_000, t1: 1_700_000_004_000 });
  });

  it("accepts t1 === t0 (a double tap) — the server decides what a zero-length span means", () => {
    expect(decodePanelAsk({ askId: ID, mode: "span", t0: 5, t1: 5 })).toEqual({ askId: ID, mode: "span", t0: 5, t1: 5 });
  });

  it("accepts a text ask, trimmed, and returns exactly its fields", () => {
    expect(decodePanelAsk({ askId: "a_B-9", mode: "text", text: "  Which bulb?  ", extra: 1 }))
      .toEqual({ askId: "a_B-9", mode: "text", text: "Which bulb?" });
    expect(PANEL_ASK_TEXT_MAX).toBe(2000);
    expect(decodePanelAsk({ askId: ID, mode: "text", text: "x".repeat(PANEL_ASK_TEXT_MAX) })?.mode).toBe("text");
  });

  it("rejects an askId outside the server's ^[A-Za-z0-9_-]{1,64}$", () => {
    for (const askId of ["", "x".repeat(65), "has space", "semi;colon", "ünïcode", 42, null, undefined]) {
      expect(decodePanelAsk({ askId, mode: "text", text: "q" }), JSON.stringify(askId)).toBeNull();
    }
  });

  it("rejects a span with t1 < t0, or a non-finite, negative or zero bound, or a non-number", () => {
    const span = { askId: ID, mode: "span" };
    expect(decodePanelAsk({ ...span, t0: 10, t1: 9 })).toBeNull();
    expect(decodePanelAsk({ ...span, t0: Number.NaN, t1: 10 })).toBeNull();
    expect(decodePanelAsk({ ...span, t0: 1, t1: Number.POSITIVE_INFINITY })).toBeNull();
    expect(decodePanelAsk({ ...span, t0: -1, t1: 10 })).toBeNull();
    expect(decodePanelAsk({ ...span, t0: 0, t1: 10 })).toBeNull();
    expect(decodePanelAsk({ ...span, t0: "1", t1: 10 })).toBeNull();
    expect(decodePanelAsk({ ...span, t0: 1 })).toBeNull();
  });

  it("rejects empty or whitespace-only text, text over PANEL_ASK_TEXT_MAX, and a non-string", () => {
    expect(decodePanelAsk({ askId: ID, mode: "text", text: "" })).toBeNull();
    expect(decodePanelAsk({ askId: ID, mode: "text", text: "   \n " })).toBeNull();
    expect(decodePanelAsk({ askId: ID, mode: "text", text: "x".repeat(PANEL_ASK_TEXT_MAX + 1) })).toBeNull();
    expect(decodePanelAsk({ askId: ID, mode: "text", text: 7 })).toBeNull();
    expect(decodePanelAsk({ askId: ID, mode: "text" })).toBeNull();
  });

  it("rejects a missing or unknown mode, and anything that is not an object", () => {
    expect(decodePanelAsk({ askId: ID, text: "q" })).toBeNull();
    expect(decodePanelAsk({ askId: ID, mode: "voice", text: "q" })).toBeNull();
    // A span's fields under a text mode, and vice versa, are not a valid ask.
    expect(decodePanelAsk({ askId: ID, mode: "text", t0: 1, t1: 2 })).toBeNull();
    expect(decodePanelAsk({ askId: ID, mode: "span", text: "q" })).toBeNull();
    for (const junk of [null, undefined, "span", 1, []]) expect(decodePanelAsk(junk)).toBeNull();
  });
});

describe("notesOf", () => {
  it("projects NoteEntry to the wire shape: id, ISO `at`, text — in arrival order", () => {
    const out = notesOf([noteEntry(0), noteEntry(1)]);
    expect(out).toEqual([
      { id: "n0", at: new Date(BASE).toISOString(), text: "note 0" },
      { id: "n1", at: new Date(BASE + 1000).toISOString(), text: "note 1" },
    ]);
  });

  it("keeps only the most recent PANEL_NOTES, newest last", () => {
    const many = Array.from({ length: PANEL_NOTES + 5 }, (_, i) => noteEntry(i));
    const out = notesOf(many);
    expect(out).toHaveLength(PANEL_NOTES);
    expect(out[0].id).toBe("n5");
    expect(out[out.length - 1].id).toBe(`n${PANEL_NOTES + 4}`);
    expect(out.map((n) => n.id)).toEqual(many.slice(5).map((n) => n.id));
  });

  it("returns everything when there are fewer than the cap", () => {
    expect(notesOf([noteEntry(0)])).toHaveLength(1);
    expect(notesOf([])).toEqual([]);
  });

  it("honours an explicit n", () => {
    const out = notesOf([noteEntry(0), noteEntry(1), noteEntry(2)], 2);
    expect(out.map((n) => n.id)).toEqual(["n1", "n2"]);
  });
});

describe("buildSnapshot notes", () => {
  it("carries the notes, capped at PANEL_NOTES, order preserved", () => {
    const many = Array.from({ length: PANEL_NOTES + 3 }, (_, i) => noteEntry(i));
    const snap = buildSnapshot(inputs({ notes: many }), "origin-a");
    expect(snap.notes).toEqual(notesOf(many));
    expect(snap.notes).toHaveLength(PANEL_NOTES);
    expect(snap.notes[0].id).toBe("n3");
    expect(snap.notes[PANEL_NOTES - 1].id).toBe(`n${PANEL_NOTES + 2}`);
    expect(typeof snap.notes[0].at).toBe("string");
  });

  it("has an empty notes list when there are none", () => {
    expect(buildSnapshot(inputs(), "origin-a").notes).toEqual([]);
  });
});

describe("createSnapshotScheduler", () => {
  let emit: ReturnType<typeof vi.fn<(s: PanelSnapshot) => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE);
    emit = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("throttles: two pushes 10 ms apart emit once, 250 ms after the FIRST, with the SECOND body", () => {
    expect(SNAPSHOT_THROTTLE_MS).toBe(250);
    const s = createSnapshotScheduler({ emit });

    s.push(body("first"));
    vi.advanceTimersByTime(10);
    s.push(body("second"));

    vi.advanceTimersByTime(239); // t = 249
    expect(emit).toHaveBeenCalledTimes(0);

    vi.advanceTimersByTime(1); // t = 250
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0].name).toBe("second");
    expect(emit.mock.calls[0][0].seq).toBe(1);
    expect(emit.mock.calls[0][0].sentAt).toBe(BASE + 250);

    // A push right after the emit arms a fresh 250 ms window.
    s.push(body("third"));
    vi.advanceTimersByTime(249); // t = 499
    expect(emit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1); // t = 500
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1][0].name).toBe("third");
    expect(emit.mock.calls[1][0].seq).toBe(2);

    s.dispose();
  });

  it("flush emits immediately and cancels the armed throttle timer", () => {
    const s = createSnapshotScheduler({ emit });

    s.push(body("now"));
    s.flush();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0].name).toBe("now");
    expect(emit.mock.calls[0][0].seq).toBe(1);

    vi.advanceTimersByTime(250);
    expect(emit).toHaveBeenCalledTimes(1); // the armed timer must have been cleared

    s.dispose();
  });

  it("flush before any push emits nothing", () => {
    const s = createSnapshotScheduler({ emit });
    s.flush();
    expect(emit).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(60_000);
    expect(emit).toHaveBeenCalledTimes(0);
    s.dispose();
  });

  it("re-sends the last snapshot every heartbeat, indefinitely, with fresh seq/sentAt", () => {
    expect(HEARTBEAT_MS).toBe(5000);
    const s = createSnapshotScheduler({ emit });

    s.push(body("only"));
    vi.advanceTimersByTime(250);
    expect(emit).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5000); // t = 5250
    expect(emit).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5000); // t = 10250
    expect(emit).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(5000); // t = 15250
    expect(emit).toHaveBeenCalledTimes(4);

    const beats = emit.mock.calls.map((c) => c[0]);
    expect(beats.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    expect(beats.map((b) => b.sentAt)).toEqual([
      BASE + 250,
      BASE + 5250,
      BASE + 10250,
      BASE + 15250,
    ]);
    expect(beats.every((b) => b.name === "only")).toBe(true);

    s.dispose();
  });

  it("never heartbeats before the first push", () => {
    const s = createSnapshotScheduler({ emit });
    vi.advanceTimersByTime(60_000);
    expect(emit).toHaveBeenCalledTimes(0);
    s.dispose();
  });

  it("dispose cancels an armed throttle timer", () => {
    const s = createSnapshotScheduler({ emit });
    s.push(body("dropped"));
    s.dispose();
    vi.advanceTimersByTime(60_000);
    expect(emit).toHaveBeenCalledTimes(0);
  });

  it("dispose cancels an armed heartbeat timer", () => {
    const s = createSnapshotScheduler({ emit });
    s.push(body("one"));
    vi.advanceTimersByTime(250);
    expect(emit).toHaveBeenCalledTimes(1);

    s.dispose();
    vi.advanceTimersByTime(60_000);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it("push and flush after dispose do nothing", () => {
    const s = createSnapshotScheduler({ emit });
    s.dispose();
    s.push(body("ghost"));
    s.flush();
    vi.advanceTimersByTime(60_000);
    expect(emit).toHaveBeenCalledTimes(0);
  });
});

describe("isStale", () => {
  it("is false just under the threshold and true at it", () => {
    expect(STALE_AFTER_MS).toBe(10_000);
    expect(isStale(BASE, BASE + 9_999)).toBe(false);
    expect(isStale(BASE, BASE + 10_000)).toBe(true);
    expect(isStale(BASE, BASE + 60_000)).toBe(true);
  });

  it("honours an explicit threshold", () => {
    expect(isStale(BASE, BASE + 999, 1000)).toBe(false);
    expect(isStale(BASE, BASE + 1000, 1000)).toBe(true);
  });
});

describe("elapsedSeconds", () => {
  const iso = new Date(BASE).toISOString();

  it("floors partial seconds", () => {
    expect(elapsedSeconds(iso, BASE + 1_999)).toBe(1);
    expect(elapsedSeconds(iso, BASE + 2_000)).toBe(2);
  });

  it("never goes negative", () => {
    expect(elapsedSeconds(iso, BASE - 5_000)).toBe(0);
  });

  it("is 0 for null or unparsable input", () => {
    expect(elapsedSeconds(null, BASE)).toBe(0);
    expect(elapsedSeconds("not a date", BASE)).toBe(0);
  });
});

describe("formatElapsed", () => {
  it("prints zero-padded HH:MM:SS", () => {
    expect(formatElapsed(0)).toBe("00:00:00");
    expect(formatElapsed(725)).toBe("00:12:05");
    expect(formatElapsed(3661)).toBe("01:01:01");
  });

  it("floors and clamps at zero", () => {
    expect(formatElapsed(59.9)).toBe("00:00:59");
    expect(formatElapsed(-42)).toBe("00:00:00");
  });
});

describe("visualsOf", () => {
  it("projects VisualEntry to the wire shape: id, file, ISO `at`, source, status — text and failure only when present, never the model", () => {
    const out = visualsOf([
      visualEntry(1),
      visualEntry(2, { status: "described", text: "A whiteboard." }),
      visualEntry(3, { status: "failed", failure: "unavailable" }),
    ]);
    expect(out).toEqual([
      { id: "v1", file: "photo_01.png", at: new Date(BASE + 1000).toISOString(), source: "paste", status: "pending" },
      { id: "v2", file: "photo_02.png", at: new Date(BASE + 2000).toISOString(), source: "paste", status: "described", text: "A whiteboard." },
      { id: "v3", file: "photo_03.png", at: new Date(BASE + 3000).toISOString(), source: "paste", status: "failed", failure: "unavailable" },
    ]);
    for (const v of out) {
      expect("model" in v).toBe(false);
      expect(typeof v.at).toBe("string");
    }
  });

  it("keeps only the most recent PANEL_VISUALS, newest last", () => {
    const many = Array.from({ length: PANEL_VISUALS + 2 }, (_, i) => visualEntry(i));
    const out = visualsOf(many);
    expect(out).toHaveLength(PANEL_VISUALS);
    expect(out[0].id).toBe("v2");
    expect(out[PANEL_VISUALS - 1].id).toBe(`v${PANEL_VISUALS + 1}`);
  });

  it("honours an explicit n", () => {
    expect(visualsOf([visualEntry(1), visualEntry(2), visualEntry(3)], 2).map((v) => v.id)).toEqual(["v2", "v3"]);
  });
});

describe("buildSnapshot visuals", () => {
  it("carries the latest IMAGE_ROW_LINES visuals, order preserved", () => {
    const many = Array.from({ length: PANEL_VISUALS + 1 }, (_, i) => visualEntry(i));
    const snap = buildSnapshot(inputs({ visuals: many }), "origin-a");
    expect(snap.visuals).toEqual(visualsOf(many, IMAGE_ROW_LINES));
    expect(snap.visuals).toHaveLength(IMAGE_ROW_LINES);
  });

  it("has an empty visuals list when there are none", () => {
    expect(buildSnapshot(inputs(), "origin-a").visuals).toEqual([]);
  });
});

describe("imagesOpen — main's own gate, on the wire", () => {
  const live = { state: "live" as const, sawLive: true, captionsPhase: "live" as const };

  it("is relay up, live seen, captions not ended — the main strip's expression, so the panel's + and the strip agree", () => {
    expect(imagesOpen(live)).toBe(true);
    expect(imagesOpen({ ...live, state: "reconnecting" })).toBe(true);
    expect(imagesOpen({ ...live, state: "interrupted" })).toBe(true);
    expect(imagesOpen({ ...live, state: "connecting" })).toBe(true);
    expect(imagesOpen({ ...live, captionsPhase: "finalizing" })).toBe(true);
    expect(imagesOpen({ ...live, sawLive: false })).toBe(false);
    expect(imagesOpen({ ...live, state: "disconnected" })).toBe(false);
    // The auto-end: event_end over SSE with the relay still up. The phase
    // alone cannot see it (derivePhase keeps the relay state), which is why
    // this is a field of its own.
    expect(imagesOpen({ ...live, captionsPhase: "ended" })).toBe(false);
    expect(derivePhase({ ...live, captionsPhase: "ended" })).toBe("live");
  });

  it("buildSnapshot carries it", () => {
    expect(buildSnapshot(inputs(live), "o").imagesOpen).toBe(true);
    expect(buildSnapshot(inputs({ ...live, captionsPhase: "ended" }), "o").imagesOpen).toBe(false);
  });
});

describe("base64 codec", () => {
  it("round-trips every byte value across many encoder chunks, and the empty buffer", () => {
    // 100 003 bytes: prime-ish, not a multiple of 3 or of the 32 KiB chunk,
    // so both the chunk seam and the base64 padding are exercised.
    const bytes = new Uint8Array(100_003);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 7 + 13) & 0xff;
    const b64 = bytesToBase64(bytes);
    expect(b64).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(b64.length).toBe(Math.ceil(bytes.length / 3) * 4);
    const back = base64ToBytes(b64);
    expect(back).toBeInstanceOf(Uint8Array);
    expect(back.length).toBe(bytes.length);
    expect(back.every((v, i) => v === bytes[i])).toBe(true);
    expect(bytesToBase64(new Uint8Array(0))).toBe("");
    expect(base64ToBytes("").length).toBe(0);
  });

  it("matches btoa on a small buffer and rejects text that is not base64", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    expect(bytesToBase64(png)).toBe(btoa(String.fromCharCode(...png)));
    expect(() => base64ToBytes("not base64!")).toThrow();
  });
});

describe("encodeVisual / decodeVisual — the panel:visual payload", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const good = (): PanelVisualPayload => encodeVisual({ id: "p1", bytes: png, mime: "image/png", source: "file" });

  it("encodes the ORIGINAL bytes as base64 with the size beside them, and decodes them back byte for byte", () => {
    const payload = good();
    expect(payload).toEqual({ v: 1, id: "p1", mime: "image/png", source: "file", size: 4, data: bytesToBase64(png) });
    const d = decodeVisual(payload);
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    expect(Array.from(d.bytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(d.id).toBe("p1");
    expect(d.mime).toBe("image/png");
    expect(d.source).toBe("file");
    expect(d.size).toBe(4);
    expect(d.wire).toBe(payload.data.length);
  });

  it("rejects the wrong shape as `shape` — null, a string, v≠1, a missing or mistyped field, an unknown source", () => {
    const base = good();
    // `source: "camera"` stays REJECTED on purpose (MEE-226 Step 0): a camera
    // acquired in the PANEL webview permanently mutes the microphone main holds
    // — measured, five live meetings, `MediaStreamTrack.muted` → true with
    // `readyState` still `live` and no recovery. Camera photos are taken in
    // MAIN and reach `addImage` directly, never over this bridge. Widening this
    // allowlist would re-open the path that kills the meeting's own audio.
    const bad: unknown[] = [
      null, "x", 42,
      { ...base, v: 2 },
      { ...base, id: 7 },
      { ...base, mime: undefined },
      { ...base, source: "camera" },
      { ...base, size: "4" },
      { ...base, data: 4 },
    ];
    for (const b of bad) {
      const d = decodeVisual(b);
      expect(d.ok, JSON.stringify(b)).toBe(false);
      if (!d.ok) expect(d.reason).toBe("shape");
    }
  });

  it("carries the id, size and wire length OUT of a rejection when they are readable, so the trace can name them", () => {
    const d = decodeVisual({ ...good(), source: "camera" });
    expect(d).toMatchObject({ ok: false, reason: "shape", id: "p1", size: 4, wire: good().data.length });
    const none = decodeVisual(null);
    expect(none).toMatchObject({ ok: false, reason: "shape", id: null, size: null, wire: null });
  });

  it("refuses a declared size over PANEL_VISUAL_MAX_BYTES as `too_large` WITHOUT decoding the data", () => {
    const d = decodeVisual({ ...good(), size: PANEL_VISUAL_MAX_BYTES + 1, data: "not base64!" });
    expect(d).toMatchObject({ ok: false, reason: "too_large", id: "p1", size: PANEL_VISUAL_MAX_BYTES + 1 });
    // At the cap exactly it is taken (the declared size then disagrees with
    // the four bytes, which is the next check's job — `corrupt`, not `too_large`).
    const at = decodeVisual({ ...good(), size: PANEL_VISUAL_MAX_BYTES });
    expect(at.ok).toBe(false);
    if (!at.ok) expect(at.reason).toBe("corrupt");
  });

  it("refuses data longer than the cap's base64 length as `too_large` WITHOUT decoding it, whatever the declared size", () => {
    // All-"A" is valid base64 (zero bytes): decoded, it would be `corrupt`
    // by length; `too_large` proves the gate ran on the wire length first.
    const d = decodeVisual({ ...good(), data: "A".repeat(PANEL_VISUAL_MAX_WIRE + 4) });
    expect(d).toMatchObject({ ok: false, reason: "too_large", id: "p1", size: 4, wire: PANEL_VISUAL_MAX_WIRE + 4 });
    expect(PANEL_VISUAL_MAX_WIRE).toBe(Math.ceil(PANEL_VISUAL_MAX_BYTES / 3) * 4);
  });

  it("calls a payload whose bytes do not match the declared size, or whose data is not base64, `corrupt`", () => {
    expect(decodeVisual({ ...good(), size: 5 })).toMatchObject({ ok: false, reason: "corrupt", id: "p1", size: 5 });
    expect(decodeVisual({ ...good(), data: "!!!!" })).toMatchObject({ ok: false, reason: "corrupt", id: "p1" });
  });
});

describe("readVisualReport — the panel's own measurement of a send", () => {
  it("passes a well-formed report through with exactly its known fields", () => {
    const r = readVisualReport({
      id: "p1", size: 13_000_000, wire: 17_333_336, encodeMs: 41, emitMs: 512,
      outcome: "acked", roundTripMs: 900, extra: "dropped",
    });
    expect(r).toEqual({ id: "p1", size: 13_000_000, wire: 17_333_336, encodeMs: 41, emitMs: 512, outcome: "acked", roundTripMs: 900 });
  });

  it("keeps a bounded error text and every outcome the panel can name; rejects anything else", () => {
    const long = "x".repeat(500);
    const r = readVisualReport({ id: "p1", size: 1, wire: 4, encodeMs: 0, emitMs: 3, outcome: "emit_failed", error: long });
    expect(r?.error).toHaveLength(REPORT_ERROR_MAX);
    expect(REPORT_ERROR_MAX).toBe(200);
    for (const outcome of ["acked", "acked_late", "refused", "emit_failed", "no_ack", "too_large"]) {
      expect(readVisualReport({ id: "p1", size: 1, wire: 4, encodeMs: 0, emitMs: 0, outcome })?.outcome).toBe(outcome);
    }
    expect(readVisualReport({ id: "p1", size: 1, wire: 4, encodeMs: 0, emitMs: 0, outcome: "sent" })).toBeNull();
    expect(readVisualReport({ id: "p1", size: "1", wire: 4, encodeMs: 0, emitMs: 0, outcome: "acked" })).toBeNull();
    expect(readVisualReport(null)).toBeNull();
    expect(readVisualReport("acked")).toBeNull();
  });
});

describe("formatBytes", () => {
  it("prints bytes, KB and MB the way the size is spoken of — one decimal for MB", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(12)).toBe("12 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1000)).toBe("1 KB");
    expect(formatBytes(480_400)).toBe("480 KB");
    expect(formatBytes(1_000_000)).toBe("1.0 MB");
    expect(formatBytes(12_900_000)).toBe("12.9 MB");
    expect(formatBytes(PANEL_VISUAL_MAX_BYTES)).toBe("67.1 MB");
  });
});

describe("panel visual constants", () => {
  it("the panel cap is the server's per-photo cap (64 MiB) and the ack wait is the panel's own stale window", () => {
    expect(PANEL_VISUAL_MAX_BYTES).toBe(64 * 1024 * 1024);
    expect(VISUAL_ACK_TIMEOUT_MS).toBe(STALE_AFTER_MS);
    expect(VISUAL_LATE_ACKS_MAX).toBeGreaterThanOrEqual(1);
  });
});

describe("the running meeting's Team / Private choice on the wire", () => {
  it("carries main's choice for the panel exactly as team or private, and nothing else", () => {
    expect(buildSnapshot(inputs({ team: "team" }), "origin-a").team).toBe("team");
    expect(buildSnapshot(inputs({ team: "private" }), "origin-a").team).toBe("private");
    expect(buildSnapshot(inputs(), "origin-a").team, "no choice shown in main: no pair in the panel").toBeNull();
    for (const odd of [null, "Team", "public", 1]) {
      expect(buildSnapshot(inputs({ team: odd as never }), "origin-a").team, String(odd)).toBeNull();
    }
  });
});
