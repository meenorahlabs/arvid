import { useEffect, useState } from "react";
import { cn } from "@arvid/core/lib/utils";
import type { SttDegradedLegs } from "@arvid/core/hooks/useCaptions";

/** Debounce window for BOTH good-news-suppressing transitions (MEE-162).
 *  Down side: a leg must stay down this long before the dot goes red — under
 *  MEE-159's backoff a struggling socket reconnects on an escalating schedule
 *  starting at 1.5s, and a single quick cycle must not strobe. Amber side:
 *  a `recovered` must hold this long before amber clears — against a MEE-163
 *  server a flapping leg emits recovered on every pipe start and degraded on
 *  every death, which would strobe amber↔green through the other input
 *  (2026-08-21 review). Bad news (a close, a degrade) always shows on its
 *  own schedule; only the all-clear is made to prove itself. */
export const LEG_DOWN_DEBOUNCE_MS = 4000;

/** Grace before a NEVER-up leg (`up === null`) is called down. Longer than
 *  the debounce on purpose: an unknown leg is not a known-down leg. At
 *  session start the them WS plus the server's second STT pipe can take more
 *  than 4s to reach ready on a slow start, and a red "not being transcribed"
 *  flash at the top of a healthy meeting is a false alarm that teaches the
 *  operator to ignore the dot. A leg that has carried nothing 15s into a
 *  live session is genuinely suspect — PCM flows continuously once a leg
 *  works, so this is not waiting on anyone to speak. */
export const LEG_STARTUP_GRACE_MS = 15_000;

export type LegDotState = "ok" | "degraded" | "muted" | "down";

/** Server-side degraded signal for ONE leg, from useCaptions.sttDegradedLegs.
 *  An attributed frame (MEE-163 servers) marks only its own leg. A
 *  speakerless frame (pre-MEE-163 servers) cannot name a leg, so
 *  `unattributed` reads as "possibly this leg" for EVERY leg — both dots go
 *  amber, matching the leg-agnostic captions-pane banner instead of
 *  contradicting it with an all-green row. Over-warning is the fail-safe
 *  direction; precision arrives when the MEE-163 server deploys. */
export function legDegraded(legs: SttDegradedLegs, leg: "you" | "them"): boolean {
  return legs[leg] || legs.unattributed;
}

const SR_STATE: Record<LegDotState, string> = {
  ok: "working",
  muted: "muted",
  degraded: "partly heard",
  down: "not heard",
};

const TITLES: Record<LegDotState, string> = {
  ok: "Audio link up — this side is reaching transcription.",
  degraded: "Transcription degraded — speech from this side may be missing.",
  muted: "Microphone silenced by the system — this side is not being recorded or transcribed. Another app may have taken the microphone.",
  down: "Link down — this side is not being transcribed. Local recording continues.",
};

/** Per-leg pipeline status dot (MEE-162, option C). The meter next to it
 *  stays pure — level means audio, which really is still recorded locally
 *  through a dead leg — while this dot answers the question the meter
 *  cannot: is this side's speech actually reaching transcription?
 *
 *  Four states from three sources of truth with different coverage:
 *  - down (red): socket liveness (useRelayConnection.legStatus) — catches
 *    transport death, which the server cannot report on a dead socket.
 *  - muted (amber bar): the UA says the mic SOURCE stopped supplying audio
 *    (MEE-227) — the OS took the device, a Bluetooth profile switched,
 *    another app seized it. Nothing else can see it: `readyState` stays
 *    "live", the meter and the socket stay healthy, and the recording is
 *    digital silence. YOU leg only — the them leg is the system tap.
 *  - degraded (amber diamond): the server's stt_degraded frame — catches a
 *    server-side pipe death behind a healthy socket.
 *  - ok (green): up, not muted, nothing degraded.
 *  No source subsumes another. `down` outranks the rest because a dead
 *  transport makes every other claim stale. `muted` outranks `degraded`
 *  because it is local, certain and actionable, where a degrade is the
 *  server's guess about speech it may have missed. And unlike the other two,
 *  muted is NOT debounced in either direction: it is an OS fact, not a flaky
 *  network signal, so its onset needs no proving, and once the user has taken
 *  the microphone back the dot must stop accusing them the same instant. */
export function LegStatusDot({
  side,
  up,
  degraded,
  muted = false,
}: {
  side: "you" | "them";
  /** Socket liveness from useRelayConnection.legStatus: true = the current
   *  socket has carried audio, false = closed, null = not yet up. */
  up: boolean | null;
  degraded: boolean;
  /** useRelayConnection.micMute.muted — the mic SOURCE is not supplying
   *  audio. Passed on the `you` dot only; there is no mic behind `them`. */
  muted?: boolean;
}) {
  const state = useLegState({ up, degraded, muted });
  return <LegDot side={side} state={state} />;
}

/** The dot's state from its three sources, with the debounces described on
 *  LegStatusDot. `active: false` (no meeting yet, or over) holds it at `ok`
 *  with no timer, so a hook that lives longer than a meeting starts each one
 *  with the startup grace, exactly as a freshly mounted dot does. */
export function useLegState({
  up,
  degraded,
  muted = false,
  active = true,
}: {
  up: boolean | null;
  degraded: boolean;
  muted?: boolean;
  active?: boolean;
}): LegDotState {
  // Down is DEBOUNCED; up is instant. false or null arms the timer; a flip
  // to true clears it, so a quick reconnect cycle never flashes red. null
  // (session just started) gets the same grace period before being called
  // down — a leg that carries nothing in its first 4s of a live session is
  // genuinely suspect, since PCM flows continuously regardless of speech.
  // The cleanup is load-bearing (review): without it a blip that recovers
  // inside the window leaves the timer live, it fires while up===true, the
  // effect (deps [up]) never re-runs, and the dot latches red for the rest
  // of the meeting on a healthy leg.
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (!active || up === true) {
      setDown(false);
      return;
    }
    // null (never up) gets the longer startup grace; false (was up or was
    // told it closed) the short debounce — see the constants' comments.
    const t = setTimeout(
      () => setDown(true),
      up === null ? LEG_STARTUP_GRACE_MS : LEG_DOWN_DEBOUNCE_MS,
    );
    return () => clearTimeout(t);
  }, [up, active]);
  // Amber mirrors it with the polarity flipped: onset instant (degradation
  // must show the moment the server says so), CLEAR debounced (see
  // LEG_DOWN_DEBOUNCE_MS — a flapping leg's recovered/degraded stream must
  // hold amber, not strobe). Same load-bearing cleanup, same reason.
  const [amber, setAmber] = useState(degraded && active);
  useEffect(() => {
    if (!active) { setAmber(false); return; }
    if (degraded) {
      setAmber(true);
      return;
    }
    const t = setTimeout(() => setAmber(false), LEG_DOWN_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [degraded, active]);
  if (!active) return "ok";
  return down ? "down" : muted ? "muted" : amber ? "degraded" : "ok";
}

/** The dot for a state already decided (by useLegState here or in a module
 *  that reports it). `name` is the side's own words for a screen reader;
 *  without it the dot names the side as it always has. */
export function LegDot({ side, state, name }: { side: string; state: LegDotState; name?: string }) {
  // Colour is never the only signal (review: red/amber/green at 6px is the
  // classic deuteranopia-confusable triple): ok is a solid disc, degraded a
  // rotated square (diamond), muted a horizontal bar, down a hollow ring.
  // Tokens, not raw palette: --go 4.55:1, --warning 4.16:1, --destructive
  // 4.96:1 against the white card — all past WCAG 1.4.11's 3:1 (computed
  // 2026-08-21; the original bg-yellow-500 sat at ~1.9:1).
  const dotClass =
    state === "ok"
      ? "rounded-full bg-go"
      : state === "degraded"
        ? "rotate-45 bg-warning"
        : state === "muted"
          ? "h-0.5 w-2 rounded-full bg-warning"
          : "rounded-full border-[1.5px] border-destructive bg-transparent";
  // The three square glyphs share one 8×8 box; the BAR owns its own, so
  // `size-2` is not emitted beside it (clsx drops the false). twMerge does not
  // collapse `size-2 h-0.5 w-2` — it merges only the other way — so leaving
  // both in would make the 8×2 bar depend on which rule Tailwind happens to
  // emit last in the built CSS. That is a cascade accident, not a decision.
  const srText = `${name ?? (side === "you" ? "Your microphone" : "The call's sound")}: ${SR_STATE[state]}`;
  return (
    <span
      data-leg={side}
      data-state={state}
      title={TITLES[state]}
      className="inline-flex items-center"
    >
      <span aria-hidden="true" className={cn(state !== "muted" && "size-2", dotClass)} />
      {/* Visually-hidden text, not aria-label: a bare span is role=generic,
          which ARIA-in-HTML forbids naming and browsers do not expose. */}
      <span className="sr-only">{srText}</span>
    </span>
  );
}
