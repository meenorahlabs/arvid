// Subscribes to the meeting server's /api/events/{event_id}/stream SSE endpoint and surfaces the
// latest source transcript (interim + final), per-language translations,
// per-language retrospective summaries, and the lifecycle phase.
//
// useCaptions no longer owns an EventSource. It receives an injected EventStream
// (from useEventStream) so the app holds a single SSE connection shared with
// other consumers such as useDiagnostics.

import { useEffect, useRef, useState } from "react";
import type { EventStream } from "@arvid/core/hooks/useEventStream";

export interface SourceTranscript {
  text: string;
  isFinal: boolean;
  id?: number;
  ts?: number;
  /** Dual-capture speaker tag (you/them); undefined for single-stream. */
  speaker?: "you" | "them";
}

/** One committed caption line for the scrollback history. Source lines are STT
 *  finals (carry a stable `id`); translation lines are language-pipeline flush
 *  chunks (carry a `lang`). Appended in arrival order so the two interleave
 *  chronologically. */
export interface CaptionEntry {
  kind: "source" | "translation";
  text: string;
  ts: number;
  lang?: string;
  id?: number;
  /** Dual-capture speaker tag (you/them) on source lines; undefined otherwise. */
  speaker?: "you" | "them";
  /** STT final ids this translation chunk covers (server `source_ids`); only on
   *  translation entries. Absent when the server sent none or sent junk — the
   *  saver then writes the line without a pairing rather than inventing one. */
  sourceIds?: number[];
}

/** Cap the in-memory scrollback so a long meeting can't grow unbounded. The
 *  full record still lives in transcript.txt on disk. */
const MAX_HISTORY = 500;

export interface Summary {
  lang: string;
  text: string;
}

export type CaptionsPhase = "live" | "finalizing" | "ended";

export interface Captions {
  source: SourceTranscript;
  translations: Record<string, string>; // lang code → latest text
  history: CaptionEntry[];               // append-only scrollback of committed lines
  summaries: Summary[];                  // append-only, server emits each once
  /** Monotonic count of STT finals seen this session. Deliberately separate
   *  from `history.length`, which is capped at MAX_HISTORY and would silently
   *  understate any meeting past that many lines (MEE-124). */
  finalsCount: number;
  /** Monotonic count of `translated` frames RECEIVED, incremented before any
   *  dedup, any entry construction and any toggle gate — so it counts what the
   *  server actually delivered, not what we chose to keep (MEE-137).
   *
   *  It exists because `translationLangs: 0` cannot distinguish "the server
   *  sent nothing" from "frames arrived and the client dropped them", and that
   *  ambiguity cost a whole debugging session: a build was blamed for a
   *  regression on evidence that could not tell those two worlds apart. Frames
   *  > 0 with langs 0 is a client bug; frames 0 is upstream of the client. */
  translationFrames: number;
  phase: CaptionsPhase;
  /** Why the event ended, from the event_end frame's `reason` field. null for a
   *  normal operator stop; "stt_lost" when the server auto-ended after the
   *  speech-to-text connection died. Surfaced to the operator in the recap. */
  endReason: string | null;
  /** True while ANY leg is degraded (aggregate of `sttDegradedLegs`): the
   *  server's STT pipe for some side died and speech is being DROPPED from
   *  the transcript. Since MEE-163 the server frames carry an additive
   *  `speaker` field and a leg-scoped `stt_recovered` clears only that leg —
   *  so this aggregate stays up while the OTHER leg is still dead. Frames
   *  from pre-MEE-163 servers are speakerless and land in
   *  `sttDegradedLegs.unattributed`, reproducing the old any-degrade /
   *  any-recover behaviour byte for byte (MEE-159/162). */
  sttDegraded: boolean;
  /** Per-leg view of the same signal, for the per-leg status dot (MEE-162).
   *  `you`/`them` are set by frames carrying `speaker` (MEE-163 servers);
   *  `unattributed` by speakerless frames (older servers), which cannot name
   *  a leg — consumers should treat `unattributed` as "possibly this leg"
   *  for every leg. A speakerless `stt_recovered` is a global claim and
   *  clears all three. */
  sttDegradedLegs: SttDegradedLegs;
  /** Monotonic count of degrade EPISODES — false→true transitions of
   *  `sttDegraded` — NOT frames (the server duplicates the degraded frame on
   *  a them-leg giveup, and frames would double-count one incident).
   *
   *  Comparability note (MEE-163): the count shifts in BOTH directions
   *  across that server deploy. Against a pre-MEE-163 server a them-leg
   *  giveup yields exactly ONE episode per meeting (no recovered ever
   *  follows, so the aggregate can never re-onset); once the server emits
   *  per-leg recovered frames, a flapping leg records N episodes — finer.
   *  But overlapping legs also make it COARSER: them-degrade, you-degrade,
   *  you-recover, you-degrade, you-recover, them-recover is one unbroken
   *  aggregate onset (1 episode) where the old client's any-frame toggling
   *  would have counted 2. Arguably more correct either way — an episode is
   *  a window of incomplete transcript — but do not compare episode counts
   *  across meetings recorded on either side of that deploy. It
   *  exists because the boolean cannot answer "was this transcript complete?"
   *  after the fact: a mid-meeting degrade + recover ends the meeting with
   *  `sttDegraded: false`, indistinguishable from a meeting where nothing was
   *  ever lost. 0 = the server never reported STT loss; >0 = speech was
   *  dropped from the transcript at some point. Persisted by Capture's
   *  meeting_end rollup (MEE-159). */
  sttDegradedEpisodes: number;
  /** Monotonic count of orphan-interim DROPS (MEE-188): a non-final `source`
   *  overwritten by a much shorter non-final from the SAME leg — i.e. a new
   *  segment's first interim replacing accumulated text whose final never
   *  arrived. Losing those words is the system contract (only finals are the
   *  record; there is no segment id on the wire and interims are persisted
   *  nowhere — committing them would create id-less lines and
   *  duplicate-on-late-final bugs), so this is observability only: >0 says
   *  the upstream endpointer starved the transcript of finals. Guards:
   *  same-leg only (in dual capture the single slot interleaves legs, and a
   *  cross-leg overwrite's final still arrives), non-final replacements only
   *  (finals are re-rendered text and may legitimately shrink), and the new
   *  text must be under HALF the old length so within-segment re-render
   *  jitter never counts. */
  orphanInterimDrops: number;
}

export interface SttDegradedLegs {
  you: boolean;
  them: boolean;
  unattributed: boolean;
}

interface TranscriptEvent {
  type: "transcript";
  text: string;
  isFinal: boolean;
  id?: number;
  ts?: number;
  confidence?: number;
  words?: unknown[];
  speaker?: "you" | "them";
}

// The server's language pipeline emits this as `translated` (see
// the meeting server's server_app/pipeline_callbacks.py `_broadcast_translated`,
// which sends {type, lang, t_id, ts, text, source_ids}. `source_ids` are the
// STT final ids of the source lines this chunk covers — the same ids that ride
// on `kind: "source"` entries. t_id/ts are typed for completeness; only lang,
// text and source_ids are consumed.
interface TranslationEvent {
  type: "translated";
  lang: string;
  text: string;
  t_id?: number;
  ts?: number;
  source_ids?: unknown;
}

interface SummaryEvent {
  type: "summary";
  lang: string;
  text: string;
}

export { sseUrlFromBaseUrl } from "@arvid/core/lib/url";

/** Reduce the server-supplied `event_end` reason to a fixed vocabulary before
 *  it can reach a trace file. `endReason` is stored verbatim from the wire and
 *  nothing else bounds it, so free-form server text — which may name a vendor
 *  or embed content — must not leave the process unclamped (MEE-124). */
export function clampEndReason(reason: string | null): string | null {
  return reason === null || reason === "stt_lost" ? reason : "other";
}

const EMPTY: Captions = {
  source: { text: "", isFinal: false },
  translations: {},
  history: [],
  summaries: [],
  finalsCount: 0,
  translationFrames: 0,
  phase: "live",
  endReason: null,
  sttDegraded: false,
  sttDegradedLegs: { you: false, them: false, unattributed: false },
  sttDegradedEpisodes: 0,
  orphanInterimDrops: 0,
};

export function useCaptions(
  stream: EventStream,
  enabled: boolean,
  // Manual-clear signal. Increment to wipe the whole panel (source, history,
  // translations, summaries — back to EMPTY) on demand, e.g. the Capture
  // "Clear" button starting a fresh meeting. Defaults to 0 so existing callers
  // (the broadcaster) are unaffected. Distinct from the automatic enabled→false
  // reset below, which fires only between events.
  clearNonce: number = 0,
  // The event these captions belong to. Server STT ids restart at 1 for every
  // event, so all per-event state resets when this changes. Defaults to null
  // for callers that don't track it (their state then only resets via
  // `enabled`/`clearNonce`, i.e. the old behaviour).
  eventId: string | null = null,
  // Whether live translation is KEPT. Off → `translated` frames are counted in
  // `translationFrames` and otherwise discarded: no scrollback line, no
  // `translations` entry, nothing for useTranslationSave to write. Defaults to
  // true so the broadcaster and every existing caller are unaffected; Capture
  // passes its user setting, which is off by default (MEE-137).
  translate: boolean = true,
): Captions {
  const [captions, setCaptions] = useState<Captions>(EMPTY);
  // Dedup state for history accumulation — kept in refs so it never triggers a
  // render and the setState updater stays pure. Source dedups by STT id (with a
  // last-text fallback); translations dedup consecutive identical chunks per
  // lang (guards against SSE replay on reconnect).
  const seenSourceIds = useRef<Set<number>>(new Set());
  const lastSourceText = useRef<string | null>(null);
  const lastTranslation = useRef<Record<string, string>>({});

  // Per-event reset. `enabled` is NOT sufficient: an event that ends without a
  // user Stop (clean WS close) leaves eventId non-null, so the app can go
  // straight from event A to event B without `enabled` ever dropping. A's seen
  // ids then suppress every one of B's — which restart at 1 — and the panel
  // stays silently empty for the whole meeting.
  //
  // Done DURING render (React's "adjust state when a prop changes" idiom), not
  // in an effect: an effect leaves one commit where eventId is already B while
  // `captions` still holds A's state, and App reads captions.phase in that same
  // flush — stamping a spurious endedAt on B. Ref writes are idempotent, so a
  // StrictMode double-invoke is harmless.
  const [prevEventId, setPrevEventId] = useState<string | null>(eventId);
  if (eventId !== prevEventId) {
    setPrevEventId(eventId);
    setCaptions(EMPTY);
    seenSourceIds.current = new Set();
    lastSourceText.current = null;
    lastTranslation.current = {};
  }

  // Manual clear: wipe captions + dedup state whenever clearNonce CHANGES after
  // mount (the mount-guard stops it firing on the initial render). Independent
  // of the subscription effect so it never re-subscribes the stream.
  const firstClear = useRef(true);
  useEffect(() => {
    if (firstClear.current) {
      firstClear.current = false;
      return;
    }
    setCaptions(EMPTY);
    seenSourceIds.current = new Set();
    lastSourceText.current = null;
    lastTranslation.current = {};
  }, [clearNonce]);

  useEffect(() => {
    if (!enabled) {
      setCaptions(EMPTY);
      seenSourceIds.current = new Set();
      lastSourceText.current = null;
      lastTranslation.current = {};
      return;
    }

    // the meeting server emits captions and lifecycle frames as named SSE
    // events (`event: caption`). The EventSource is owned by useEventStream;
    // we subscribe to the caption channel via the injected stream.
    const onCaption = (e: MessageEvent<string>) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== "object") return;
      const msg = parsed as { type?: string };

      if (msg.type === "transcript") {
        const t = msg as unknown as TranscriptEvent;
        // Dual-capture speaker tag (additive; undefined for single-stream).
        const speaker =
          t.speaker === "you" || t.speaker === "them" ? t.speaker : undefined;
        // Commit a finalized source line to the scrollback (dedup by id, with a
        // last-text fallback for frames that lack an id).
        let entry: CaptionEntry | null = null;
        if (t.isFinal) {
          const trimmed = t.text.trim();
          const fresh =
            typeof t.id === "number"
              ? !seenSourceIds.current.has(t.id)
              : trimmed.length > 0 && trimmed !== lastSourceText.current;
          if (trimmed.length > 0 && fresh) {
            if (typeof t.id === "number") seenSourceIds.current.add(t.id);
            lastSourceText.current = trimmed;
            entry = { kind: "source", text: t.text, ts: t.ts ?? Date.now(), id: t.id, speaker };
          }
        }
        setCaptions((prev) => ({
          ...prev,
          source: { text: t.text, isFinal: t.isFinal, id: t.id, ts: t.ts, speaker },
          history: entry
            ? [...prev.history, entry].slice(-MAX_HISTORY)
            : prev.history,
          finalsCount: entry ? prev.finalsCount + 1 : prev.finalsCount,
          orphanInterimDrops:
            prev.orphanInterimDrops +
            (!prev.source.isFinal &&
            !t.isFinal &&
            prev.source.speaker === speaker &&
            t.text.trim().length < prev.source.text.trim().length / 2
              ? 1
              : 0),
        }));
      } else if (msg.type === "translated") {
        const t = msg as unknown as TranslationEvent;
        // Each translation frame is a new flush chunk — append it (skip exact
        // consecutive repeats per lang from SSE replay).
        const trimmed = t.text.trim();
        let entry: CaptionEntry | null = null;
        // `translate` off: the frame is still COUNTED (below) but nothing is
        // kept — no scrollback line, no translations entry, so nothing renders
        // and useTranslationSave has nothing to write (MEE-137).
        //
        // This gate is client-side and says nothing about what was REQUESTED.
        // MEE-137 left the create-event payload untouched and flagged "make
        // off stop REQUESTING translation" as a separate decision with a
        // live-run cost; MEE-158 took it, in Capture only: Capture now sends
        // `targetLanguages: []` unless a target is picked AND the meeting is
        // dual, so in the steady state no `translated` frame is produced to
        // drop. The gate still earns its place — Capture's controls stay
        // editable through the connect window, after the payload has gone,
        // and every other caller (the broadcaster) omits the argument and
        // keeps the default `true`, rendering translations exactly as before.
        if (translate && trimmed.length > 0
            && lastTranslation.current[t.lang] !== trimmed) {
          lastTranslation.current[t.lang] = trimmed;
          // `source_ids` is wire data — validate before it reaches a file.
          // Keep only numbers, in the order given; attach nothing at all when
          // the result is empty, so translated_<lang>.txt never carries an
          // invented pairing (MEE-136).
          const ids = Array.isArray(t.source_ids)
            ? t.source_ids.filter((n): n is number => typeof n === "number")
            : [];
          entry = { kind: "translation", text: t.text, ts: Date.now(), lang: t.lang };
          if (ids.length > 0) entry.sourceIds = ids;
        }
        setCaptions((prev) => ({
          ...prev,
          // Counted whatever the toggle says, and before any dedup: this is
          // "what the server delivered", the one number that separates a
          // client drop from an upstream silence (MEE-137).
          translationFrames: prev.translationFrames + 1,
          translations: translate
            ? { ...prev.translations, [t.lang]: t.text }
            : prev.translations,
          history: entry
            ? [...prev.history, entry].slice(-MAX_HISTORY)
            : prev.history,
        }));
      } else if (msg.type === "stream_ended") {
        // Audio drain done; summaries about to arrive. Holds the UI in
        // "Finalizing…" until event_end (≤15s drain + Mercury call time).
        setCaptions((prev) => ({ ...prev, phase: "finalizing" }));
      } else if (msg.type === "summary") {
        const s = msg as unknown as SummaryEvent;
        if (typeof s.lang !== "string" || typeof s.text !== "string") return;
        setCaptions((prev) => ({
          ...prev,
          summaries: [...prev.summaries, { lang: s.lang, text: s.text }],
        }));
      } else if (msg.type === "event_end") {
        // Terminal — server guarantees no further frames. Set phase to ended.
        // Do NOT close the shared EventSource here; that is useEventStream's
        // responsibility on unmount/disable. Capture the optional `reason`
        // (e.g. "stt_lost") so the recap can tell the operator WHY it ended.
        const reason = (msg as { reason?: unknown }).reason;
        setCaptions((prev) => ({
          ...prev,
          phase: "ended",
          endReason: typeof reason === "string" ? reason : null,
        }));
      } else if (msg.type === "stt_degraded" || msg.type === "stt_recovered") {
        // The one frame that says "speech is being dropped from the
        // transcript". It used to fall through to the ignore comment below,
        // so a dead them leg showed a healthy meeting end to end (MEE-159).
        // The server can emit duplicate stt_degraded frames on a them-leg
        // giveup; returning `prev` keeps a no-op frame from forcing a render.
        const degraded = msg.type === "stt_degraded";
        // Additive MEE-163 field. Absent (pre-MEE-163 server) or unknown
        // values fall to `unattributed` — never dropped: an unattributable
        // degrade is still a degrade.
        const rawSpeaker = (msg as { speaker?: unknown }).speaker;
        const leg =
          rawSpeaker === "you" || rawSpeaker === "them" ? rawSpeaker : null;
        setCaptions((prev) => {
          const legs = { ...prev.sttDegradedLegs };
          if (leg !== null) {
            legs[leg] = degraded;
          } else if (degraded) {
            legs.unattributed = true;
          } else {
            // A speakerless recovered is an old server's global claim — but
            // old servers only ever SET `unattributed`, so that is all it
            // can honestly clear. The attributed marks are deliberately left
            // alone: they exist only in a world where every recovery carries
            // a speaker (a MEE-163 server attributes both frames, an event
            // never spans a server deploy), so clearing them here was
            // unreachable code that no test could turn red — and if the
            // impossible frame ever did arrive, keeping the warning up is
            // the fail-safe direction (2026-08-21 review).
            legs.unattributed = false;
          }
          const agg = legs.you || legs.them || legs.unattributed;
          if (
            legs.you === prev.sttDegradedLegs.you &&
            legs.them === prev.sttDegradedLegs.them &&
            legs.unattributed === prev.sttDegradedLegs.unattributed
          ) {
            return prev; // duplicate frame: same OBJECT — no render, no double-count
          }
          return {
            ...prev,
            sttDegraded: agg,
            sttDegradedLegs: legs,
            // Count the onset (false→true of the AGGREGATE) only: an episode
            // is one incident of incomplete transcript, regardless of how
            // many frames — or how many legs — announce it.
            sttDegradedEpisodes:
              prev.sttDegradedEpisodes + (agg && !prev.sttDegraded ? 1 : 0),
          };
        });
      }
      // Other types (meta, edits, viewer counts) ignored.
    };

    const unsubscribe = stream.subscribe(onCaption);
    return unsubscribe;
    // `translate` is read inside onCaption, so it belongs here — omit it and
    // the handler keeps the value it closed over at subscribe time, i.e.
    // toggling mid-session would appear to do nothing until the next event.
  }, [stream, enabled, translate]);

  return captions;
}
