// Capture's Activity (spec §2.1, §3.2): App.tsx:103-839 hoisted VERBATIM into a
// headless component the shell mounts once, above the router, for the app's
// lifetime. It owns every resource whose unmount would be a loss — the relay,
// the audio graph, the SSE, the writers, the trace, the sync, the panel bridge —
// and renders only a context provider. The View (../views/CaptureView.tsx) reads
// the context; the engine hooks are unchanged, only hoisted.
//
// P3a was the literal hoist: no string extraction, no renames, no context split,
// plus the reportStatus effect at the bottom (§3.2). P4 then moved what the
// SHELL owns out of here — the gateway settings, the app version, the ⌘, and ⌘Q
// listeners and the quit flow (spec §2.3, §4.3) — and reads them back through
// `useShell()`.
//
// One deliberate departure from "renders only a context provider" (P5,
// MEE-219): the two dialogs the SESSION raises — the recap when a meeting ends
// and the countdown when the server is about to auto-end it — are rendered
// HERE, beside the children, not by the View. Every prop they need is this
// component's state, and the View is unmounted whenever the user is on Hjem or
// another module; a dialog owned by the View would then render nowhere visible
// — the MEE-212 shape (a prompt in a hidden surface, no way out). Both are
// `fixed inset-0` overlays with no layout footprint, so the Activity still
// contributes nothing to the page's layout. navigation.test.tsx pins it.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useCaptions, sseUrlFromBaseUrl, clampEndReason } from "@arvid/core/hooks/useCaptions";
import { useAssistFrames, useAssistSave, postEventAsk } from "./assistSeam";
import { isTerminal, mergeAssist, type AssistFrame } from "@/modules/capture/lib/assistFrame";
import { useTranscriptSave } from "@arvid/core/hooks/useTranscriptSave";
import { useTranslationSave } from "@arvid/core/hooks/useTranslationSave";
import { useSummarySave } from "@arvid/core/hooks/useSummarySave";
import { useAudioRecord } from "@arvid/core/hooks/useAudioRecord";
import { eventFolderName, parseNotesFile } from "@arvid/core/lib/transcript";
import { useVoiceFilesRemoval } from "@/modules/capture/hooks/useVoiceFilesRemoval";
import { micMutedMs } from "@arvid/core/lib/mic-mute";
import { LANGUAGES } from "@arvid/core/lib/languages";
import { documentDir } from "@tauri-apps/api/path";
import { openPath } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { BaseDirectory, readFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { useMeetingSync, resetSyncLatch, syncDisabled } from "./syncSeam";
import { openTrace, openAppTrace, type TraceWriter } from "@/modules/capture/lib/trace";
import * as storage from "@/modules/capture/storage";
import { useUploadJobs } from "@/modules/capture/hooks/useUploadJobs";
import { usePanelBridge } from "@/modules/capture/hooks/usePanelBridge";
import { useCardLine } from "@/modules/capture/hooks/useCardLine";
import { useSessionHealth } from "@/modules/capture/hooks/useSessionHealth";
import { meetingHasPage, useAddDraft } from "@/modules/capture/hooks/useAddDraft";
import { useMyLanguages } from "@/modules/capture/hooks/useMyLanguages";
import { useDropAnywhere } from "@/modules/capture/hooks/useDropAnywhere";
import { useVisualContext } from "@/modules/capture/hooks/useVisualContext";
import { useCamera } from "@/modules/capture/hooks/useCamera";
import { useScreenshot } from "@/modules/capture/hooks/useScreenshot";
import { useScreenshotShortcut } from "@/modules/capture/hooks/useScreenshotShortcut";
import { usePanelHide } from "@/modules/capture/hooks/usePanelHide";
import { useOpenInLinks } from "@/modules/capture/hooks/useOpenInLinks";
import { useLiveNotes } from "@/modules/capture/hooks/useLiveNotes";
import { derivePhase } from "@/modules/capture/lib/panelBridge";
import { assistantEntries } from "@/modules/capture/lib/noteSheet";
import { visualsProvenance } from "@/modules/capture/lib/visualContext";
import { stopAtLimit } from "@/modules/capture/lib/credits";
import { useCalendarLink } from "@/modules/capture/hooks/useCalendarLink";
import {
  SCREENSHOTS_READ, SETTINGS_SECTION, makeDescribeImage, armOwnCredits, noCreditsToStart, notConnectedToStart, openAccountBilling, payerRefusedStart, resetVisionLatch, useAccountBalance, useAccountFolder, useEventStream, useOwnCreditsHeld, usePipelineReady, useRelayConnection, visionDisabled, useAccountStart, useAddedFiles,
} from "./pipelineSeam";
import { useMeetingStamp } from "@/modules/capture/hooks/useMeetingStamp";
import { stampOf } from "@/lib/meetingStamp";
import { useTeamChoice } from "@/modules/capture/hooks/useTeamChoice";
import { useSheetState } from "@/modules/capture/hooks/useSheetState";
import { useTeamView } from "@/lib/teamView";
import { useNotesSave, type NoteEntry } from "@arvid/core/hooks/useNotesSave";
import { type MeetingDetailsValue } from "@/modules/capture/views/notes";
import { useMeetingMetadataSave } from "../hooks/useMeetingMetadataSave";
import { metadataToHeader, type MeetingMetadata, type MeetingVisual } from "@/lib/meeting-metadata";
import { useShell } from "@/shell/services";
import { copyText } from "@/lib/copyText";
import { RecapModal } from "@/modules/capture/views/recap-modal";
import { CountdownModal } from "@/modules/capture/views/countdown-modal";
import { CameraModal } from "@/modules/capture/views/camera-modal";
import { ImagesView } from "@/modules/capture/views/images-view";
import { CaptureContext, type CaptureContextValue } from "./context";

const ROOT = storage.EVENTS_DIR;
// Pre-Start notes' holding path: under arvid-capture/ (capability-scoped) but
// OUTSIDE arvid-capture/events/, so no sync sweep can ever see it, and
// deliberately not named notes.txt so it can never be mistaken for an event
// file.
const NOTES_HOLDING_PATH = storage.NOTES_HOLDING_PATH;
// The prep document's HEADER, held beside its body. Without this the notes come
// back after a relaunch but the title and byline above them do not, so the page
// half-restores — which reads as a bug. Discarded once a meeting goes LIVE (from
// then on the meeting's own meeting.json owns those values), so a restored draft
// header can never leak into a later meeting: MEE-38 governs meeting->meeting
// carry-over and is untouched by this.
const DRAFT_META_PATH = storage.DRAFT_META_PATH;
// `arvid-capture.serverUrl` / `.token` are the SHELL's keys now (Shell.tsx).
const LS = {
  myLang: "arvid-capture.myLang",
  yourLang: "arvid-capture.yourLang",
  dual: "arvid-capture.dual",
  translate: "arvid-capture.translate",
};
const stored = (k: string, d = "") => localStorage.getItem(k) ?? d;
/** Read the persisted translation setting (MEE-158). The stored value is now a
 *  TARGET LANGUAGE CODE, or "" for off — with a read-side migration for the
 *  legacy boolean this key used to hold: "1" meant "translate, into my own
 *  language", so it becomes `yourLang`; "0", absent, and anything that is not a
 *  known language code are all off. The two shapes cannot collide — no language
 *  code is "0" or "1" — so one key serves both without a version marker.
 *
 *  BOTH returns are validated against LANGUAGES, the migration included:
 *  `yourLang` is itself an unvalidated localStorage read (`yourLang`, falling
 *  back to the legacy `myLang`), and the DeepL code "nb" was persisted there
 *  historically — see languages.ts, which keeps `normalizeSourceLang` for
 *  exactly that install. Migrating one of those unchecked would put a code the
 *  server does not know into `target_languages`. Unknown ⇒ off, never a guess. */
const readTranslateTo = (raw: string, yourLang: string): string | null => {
  const known = (code: string) => LANGUAGES.some((l) => l.code === code);
  if (raw === "1") return known(yourLang) ? yourLang : null;
  return known(raw) ? raw : null;
};
/** True when every user-entered metadata field is blank. Used both to avoid
 *  writing an empty draft header and to make restoring it non-destructive. */
const draftMetaIsEmpty = (d: MeetingDetailsValue) =>
  !d.name.trim() && !d.participants.trim() && !d.topic.trim() && !d.references.trim();
// Metadata defaults — not persisted, so each app launch (and each new meeting,
// via the reset below) starts clean. The name defaults to EMPTY so the page
// title shows its "Untitled meeting" placeholder rather than literal text the
// user has to select and delete. Seeding the event-folder name is no longer
// this field's job — see `sessionSeed`.
const DEFAULT_DETAILS: MeetingDetailsValue = { name: "", participants: "", topic: "", references: "" };

export function CaptureSession({ children }: { children: ReactNode }) {
  // Gateway URL and token are the SHELL's (spec §2.3, §5.2): one copy, in
  // Shell.tsx, backed by the legacy `arvid-capture.*` keys; the Settings modal
  // (⌘,) edits that copy, so there is still no second copy to drift and no
  // cross-webview sync to get wrong (MEE-126). This module reads them here and
  // never touches the keys. `appVersion`, `openSettings`, `reportStatus`,
  // `onDiagnostic` and `t` come the same way. `meeting` is the bus the assist
  // module listens on (MEE-236) and `navigate` is how the recap and the panel
  // send the user there.
  const { settings, appVersion, openSettings, reportStatus, onDiagnostic, t, locale, meeting, navigate } = useShell();
  const openSetupSettings = useCallback(() => openSettings(SETTINGS_SECTION), [openSettings]);
  const { serverUrl, token } = settings;
  const { ready, known: readyKnown, notReadyHintKey, account, languages } = usePipelineReady(settings);
  const accountBalance = useAccountBalance();
  const ownCreditsNext = useOwnCreditsHeld();
  // --- The trace writers: declared FIRST, ahead of every effect and hook that
  // writes through them. Mount effects run in declaration order, so the app
  // writer's effect has to precede the credential effect below or a line logged
  // there at mount goes nowhere; and useRelayConnection's onTrace closure reads
  // traceRef, where relying on closure timing to dodge the TDZ would be a trap
  // for the next reader. The session writer itself is opened in onStart() —
  // see openSessionTrace(). ---
  const traceRef = useRef<TraceWriter | null>(null);

  // The APP-level writer, `logs/app_<date>.jsonl`, open from mount (MEE-224).
  // `traceRef` opens at Start, but the launch sweep fires 3 s after mount — so
  // its `sync_disabled`, the one line that explains an upload outage, went
  // nowhere, and 24 hours of nothing uploaded read as "sync never ran".
  //
  // A FALLBACK, not a second sink: `lifecycleLog` writes to the session writer
  // whenever one is current and to this one only when none is. Chosen over
  // mirroring lifecycle lines into both files because (1) every line then has
  // exactly one home, so the session file stays what it is today, byte for
  // byte — openSessionTrace's ordering (the MEE-122 finding-7 leak) is not
  // touched; (2) the shell's quit drain awaits ONE write promise from
  // onDiagnostic, which a dual write would have to combine; and (3) the gap
  // this closes is precisely the stretch with no session writer: launch to the
  // first Start. After that the session writer stays current for the rest of
  // the run, exactly as before — post-meeting sync, a later credential fix and
  // the quit keep landing in the last meeting's file.
  const appTraceRef = useRef<TraceWriter | null>(null);
  useEffect(() => {
    const tw = openAppTrace();
    appTraceRef.current = tw;
    return () => {
      appTraceRef.current = null;
      void tw.close();
    };
  }, []);
  // Build version, once getVersion() resolves — it is async, so it is unknown
  // at mount and cannot ride the opening line. The file an operator sends in
  // has to answer "which build?" (MEE-122 finding 5); the `session` line does
  // that for meetings, this does for the stretch before one.
  useEffect(() => {
    if (appVersion !== undefined) void appTraceRef.current?.log("app_version", { appVersion });
  }, [appVersion]);
  /** Trace an app-lifecycle line: the session file if a session has opened,
   *  else the app file. Meeting-scoped sinks (relay steps, sidecar status,
   *  relay_state, status) keep writing to traceRef directly — they either
   *  cannot fire without a session or say nothing outside one. Stable, so the
   *  onDiagnostic subscription below is taken once. */
  const lifecycleLog = useCallback(
    (type: string, data?: unknown) => (traceRef.current ?? appTraceRef.current)?.log(type, data),
    [],
  );

  // Source language(s). In dual mode each side picks its own; single mode uses
  // yourLang. Nothing is chosen until the person presses a language in the box.
  const myLanguages = useMyLanguages(languages);
  const { yourLang, theirLang } = myLanguages;
  const [details, setDetails] = useState<MeetingDetailsValue>(DEFAULT_DETAILS);
  const patchDetails = (patch: Partial<MeetingDetailsValue>) =>
    setDetails((d) => ({ ...d, ...patch }));
  // What seeds the event FOLDER name. The title now legitimately starts empty
  // (its placeholder is the prompt), and slugifySessionName("") falls back to
  // "arvid-broadcast" — the broadcaster's default, wrong for this app. Fall back
  // to "capture" instead, preserving the capture_<date>_<time> folders the app
  // has always produced. `meta.name` keeps the raw user text; metadataToJson
  // already drops it when blank.
  const sessionSeed = details.name.trim() || "capture";
  // Per-session channel choice: dual (you+them, default) or single mono mix.
  // Only takes effect when the server's meeting config has dual_capture on;
  // off → the request is ignored and the meeting stays mono.
  const [dualMode, setDualMode] = useState(() => stored(LS.dual, "1") !== "0");
  // Live translation TARGET, or null for off — the default (MEE-158; it was a
  // boolean until then). Default OFF, unlike dual mode, which defaults on: a
  // user who wants translated captions opts in, everyone else gets the spoken
  // words only and nothing extra written to disk (MEE-137).
  const [translateTo, setTranslateTo] = useState<string | null>(
    () => readTranslateTo(stored(LS.translate), stored(LS.yourLang, stored(LS.myLang))));
  // THE translate gate (MEE-158). Translation runs only when a target is picked
  // AND the meeting is dual: the server translates the THEM channel only, so a
  // mono mix has nothing to translate and the client must ask for nothing at
  // all — an empty `target_languages` runs no server pipeline. Mono NEVER
  // translates, whatever target is remembered from a previous dual meeting.
  //
  // One expression feeds BOTH the create-event payload and the caption display
  // gate below, so what the app requests and what it renders cannot disagree.
  const translationTargets = translateTo !== null && dualMode ? [translateTo] : [];
  const translationOn = translationTargets.length > 0;
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [startedAt, setStartedAt] = useState<Date | null>(null);
  const [endedAt, setEndedAt] = useState<Date | null>(null);
  const [recapDismissed, setRecapDismissed] = useState(false);
  // The meeting's name as it was when it ended; see `endedName` in context.ts.
  const [endedName, setEndedName] = useState("");
  const [notes, setNotes] = useState<NoteEntry[]>([]);
  // Declared up here with the other session state because both the notes writer
  // and the draft-header effect below depend on it. Latched in the effect beside
  // sawLiveRef further down, on the genuine "live" signal only.
  const [sawLive, setSawLive] = useState(false);
  const [view, setView] = useState<"live" | "upload" | "link">("live");
  // The seed FROZEN for the duration of a session. Everything that derives an
  // event folder reads this, never `sessionSeed` directly.
  //
  // Why: the title stays editable while the meeting runs, and at meeting end
  // `resetDetails()` empties it (MEE-38), which drops `sessionSeed` to "capture"
  // while `startedAt` is still set. Every folder-deriving hook keys on that name,
  // so they would all re-pin to a phantom `events/capture_<date>_<time>/` — the
  // notes writer would adopt into it, the trace would reopen there, "Open folder"
  // would point at it, and a trailing summary sync would upload that instead of
  // the real meeting. Start takes the seed from the title as it is then; a later
  // rename changes `meeting.json`'s name and never the folder.
  const [folderSeed, setFolderSeed] = useState("capture");
  useEffect(() => {
    if (!startedAt) setFolderSeed(sessionSeed);   // free to track while idle
  }, [sessionSeed, startedAt]);

  // A credential edit retires the session sync latch. The 401/403/503 that set
  // it judged the OLD values (MEE-84), and with the fields now behind ⌘, a user
  // who fixes a bad token would otherwise see nothing change until they quit and
  // reopen — the shape of the 2026-08-06 two-day upload outage. Re-latches by
  // itself on the next failing response, so this cannot become a retry loop.
  //
  // The trace records the TRANSITION only. This effect fires on every keystroke,
  // so an unconditional line would write ~40 entries for one typed token against
  // a healthy baseline of six (MEE-124's flood lesson). Latched→cleared is the
  // only interesting event, and it carries no payload — never the URL or token.
  // A fix made before the first Start lands in the app-level trace (MEE-224).
  useEffect(() => {
    const wasLatched = syncDisabled();
    resetSyncLatch();
    if (wasLatched) void lifecycleLog("sync_latch_reset", {});
    // The vision latch (visionApi.ts) is the same verdict on the same
    // credentials — or on the server's vision config — and retires the same
    // way; without this a token granted `vision` mid-session would keep
    // refusing photos until the app was reopened.
    const visionWasLatched = visionDisabled();
    resetVisionLatch();
    if (visionWasLatched) void lifecycleLog("vision_latch_reset", {});
  }, [serverUrl, token]);

  useEffect(() => { localStorage.setItem(LS.dual, dualMode ? "1" : "0"); }, [dualMode]);
  // "" is the off marker; readTranslateTo maps it (and the legacy "0") back to
  // null. Never cleared by the mono branch — see the Translation section below.
  useEffect(() => { localStorage.setItem(LS.translate, translateTo ?? ""); }, [translateTo]);

  useEffect(() => {
    (async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
      } catch { /* no permission yet */ }
      const list = (await navigator.mediaDevices.enumerateDevices())
        .filter((d) => d.kind === "audioinput");
      setDevices(list);
      setDeviceId((cur) => cur || list[0]?.deviceId || "");
    })();
  }, []);

  // Rehydrate pre-Start notes left on disk from a previous app session (the
  // holding file — e.g. an agenda written the day before). Mount-once and
  // only applied when `notes` is still empty, so it can never clobber
  // anything the user already typed. readFile + TextDecoder, NOT
  // readTextFile — that's a separate Tauri permission the app doesn't have;
  // fs:allow-read-file covers readFile only. Missing/empty file and read
  // errors are no-ops.
  useEffect(() => {
    void (async () => {
      try {
        const bytes = await readFile(NOTES_HOLDING_PATH, { baseDir: BaseDirectory.Document });
        const entries = parseNotesFile(new TextDecoder().decode(bytes), new Date());
        if (entries.length > 0)
          setNotes((prev) => prev.length === 0
            ? entries.map((e) => ({ id: crypto.randomUUID(), ...e }))
            : prev);
      } catch { /* no draft on disk — fine */ }
      // …and the header that goes with it, so the page restores whole rather
      // than body-only. Same guard: only when nothing has been typed yet.
      try {
        const bytes = await readFile(DRAFT_META_PATH, { baseDir: BaseDirectory.Document });
        const raw = JSON.parse(new TextDecoder().decode(bytes)) as Partial<MeetingDetailsValue>;
        const restored: MeetingDetailsValue = {
          name: typeof raw.name === "string" ? raw.name : "",
          participants: typeof raw.participants === "string" ? raw.participants : "",
          topic: typeof raw.topic === "string" ? raw.topic : "",
          references: typeof raw.references === "string" ? raw.references : "",
        };
        if (draftMetaIsEmpty(restored)) return;
        setDetails((prev) => (draftMetaIsEmpty(prev) ? restored : prev));
      } catch { /* no draft header, or unreadable JSON — fine */ }
    })();
  }, []);

  // Persist the draft header, and discard it only once a meeting has genuinely
  // gone LIVE — not merely when Start was pressed.
  //
  // Gating on `startedAt` destroyed the draft on any failed connect: on
  // 2026-08-06 a 401 Unauthorized killed a meeting one second in, and the
  // agenda was wiped anyway. `sawLive` latches only on the real "live" signal,
  // so a failed Start now leaves the prep document intact for the next attempt.
  // Kept in step with the notes holding file, which is gated the same way.
  const draftMetaClearedRef = useRef(false);
  useEffect(() => {
    if (sawLive) {
      if (draftMetaClearedRef.current) return;
      draftMetaClearedRef.current = true;
      // The meeting is real; its own meeting.json owns these values now.
      void writeTextFile(DRAFT_META_PATH, "{}", { baseDir: BaseDirectory.Document })
        .catch(() => {});
      return;
    }
    if (draftMetaIsEmpty(details)) return;
    const body = JSON.stringify(details);
    const t = setTimeout(() => {
      void writeTextFile(DRAFT_META_PATH, body, { baseDir: BaseDirectory.Document })
        .catch((e) => console.warn("[draft-meta] write failed:", e));
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [details.name, details.participants, details.topic, details.references, sawLive]);

  const {
    state, error, warning, start, stop, eventId, audioNode, themNode,
    legStatus, micMute, autoEndWarning, continueEvent, dismissAutoEndWarning, assistEnabled,
  } = useRelayConnection({
    // Feed the start sequence's own step lines into the session trace, so a
    // hang can be attributed to a specific await rather than a silent gap
    // (MEE-122 finding 6). No-op until the trace opens, which is the same
    // commit the session starts.
    onTrace: (type, data) => { void traceRef.current?.log(type, data); },
  });
  const calendar = useCalendarLink({ idle: state === "disconnected", details, patchDetails });
  // Dual capture is active when the hook surfaced a "them" node.
  const dual = themNode !== null;

  const [liveEventId, setLiveEventId] = useState<string | null>(null);
  // Whose meeting this is, read once at Start and kept to the last write; an account meeting adds its Start answer.
  const stampSource = useMeetingStamp(startedAt);
  // Team or Private: the pick before Start, latched at Start, then the running meeting's own choice.
  const team = useTeamChoice(useTeamView(), state !== "disconnected" && sawLive);
  const accountStart = useAccountStart(liveEventId);
  // The meeting-detected card asks what its "Start recording" would record; its Team / Private pair is the box's.
  useCardLine({
    ready, yourLang, theirLang, offered: myLanguages.offered, devices, deviceId,
    team: state === "disconnected" ? team.shown : null, onTeam: team.pick,
  });
  // The SSE must STOP once the event is over. event_end is terminal (the server
  // guarantees no further frames), but useCaptions deliberately does not close
  // the stream — that is the owner's job, and this is the owner. Left open, the
  // server closes each connection because the meeting has ended, and the
  // browser's OWN EventSource reconnect re-opens it every ~3s forever, waking
  // the gateway each time (seen in dev 2026-08-05, still going minutes after a
  // 21-second meeting). Because that loop is the browser's, useEventStream's
  // retry cap cannot govern it — only disabling can.
  const [streamEnded, setStreamEnded] = useState(false);
  // Whether Arvid Help is on for THIS meeting, latched like `liveEventId`.
  // The relay's `assistEnabled` is the create response's word while the event
  // exists, but endEvent clears it WITH the eventId at Stop — before event_end
  // closes the stream, while the server can still answer an ask on it. Fed
  // raw to the bus, that clear read as `assistEnabled: false` for the whole
  // drain, and the assist module — which reads the flag before it POSTs —
  // told an enabled account "not enabled" and sent nothing. So the flag is
  // latched true when the relay says so for an existing event (both land in
  // one commit at create), and cleared only where `liveEventId` is cleared —
  // a new Start's `connecting`, and Clear. The bus, the panel snapshot and
  // the context all read the LATCH, never the relay's flag.
  const [assistEnabledLatched, setAssistEnabledLatched] = useState(false);
  useEffect(() => {
    if (eventId !== null) {
      setLiveEventId(eventId);
      // Only a new event gets a live stream again. The event the stream already
      // belongs to keeps its closed stream when the relay's state moves on: after
      // the server's event_end the relay hook reconnects and re-reports the same
      // id, and reopening would hit an event that is gone. The comparison reads
      // `liveEventIdRef` (declared with the panel bridge below), not the state:
      // as a dependency it would rerun this effect when Clear nulls the id and
      // take the id back.
      if (eventId !== liveEventIdRef.current) setStreamEnded(false);
    } else if (state === "connecting") {
      setLiveEventId(null);
      setAssistEnabledLatched(false);
    }
  }, [eventId, state]);
  useEffect(() => {
    if (eventId !== null && assistEnabled) setAssistEnabledLatched(true);
  }, [eventId, assistEnabled]);

  const sseUrl = liveEventId ? sseUrlFromBaseUrl(serverUrl, liveEventId) : null;
  // The caption stream effect is enabled exactly when this is true. Extracted
  // because the Settings gateway lock keys on it too: editing `serverUrl`
  // re-keys the effect below and tears the stream down, so the field must be
  // locked over precisely this window — not over `isLiveOrFinalizing`, which is
  // still false during the `starting` gap where the event already exists and
  // the stream is already open (`liveEventId` is set from `eventId`, before
  // `state === "live"` sets sawLive). One value, so the lock and the stream can
  // never disagree.
  // Note it stays true after a meeting that WENT LIVE and then ends without an
  // `event_end` frame — the gateway-unreachable-after-live case — until "Clear"
  // clears `liveEventId`; the lock note in the modal points the user at
  // that escape hatch. A start that never reached `live` is different: the
  // never-went-live effect below (beside `sawLiveRef`) SETS `streamEnded` itself
  // once `endEvent()` runs, which is what closes the stream and so releases the
  // lock — that case does not need "Clear" and does not stay locked.
  const captionStreamOpen = liveEventId !== null && !streamEnded;
  const stream = useEventStream(
    sseUrl,
    captionStreamOpen,
    (type, data) => { void traceRef.current?.log(type, data); },
  );
  // Bumped by the manual "Clear" button to wipe the captions panel back to a
  // clean slate (the metadata fields reset alongside it — see onClearAll).
  const [clearNonce, setClearNonce] = useState(0);
  const sheetState = useSheetState(sawLive || state === "live", clearNonce);
  // The 5th arg is the DISPLAY gate: `translated` frames are still counted in
  // `translationFrames` when it is false (the one number that separates "no
  // frames came" from "frames came and we dropped them" — MEE-137), but nothing
  // is rendered or written.
  //
  // This is LIVE state, not a snapshot taken at Start, and the two genuinely
  // can differ: `inSession` is `state !== "disconnected" && sawLive`, so the
  // setup summary — and through its box, where-the-meeting-is and Translate —
  // stays reachable for the whole CONNECT WINDOW after Start, while the
  // create-event payload has already been sent. Changing a choice in that
  // window therefore changes what is KEPT without changing what was REQUESTED.
  //
  // Deliberately not frozen, because the divergence only ever runs
  // fail-closed: flipping to Off (or to In the room) makes the client discard
  // translations it already asked for — the exact shape MEE-137 shipped, where
  // the user's current choice wins over frames in flight — while flipping the
  // other way opens a gate no frames arrive at, since the event was created
  // asking for none. Freezing at Start would buy nothing and cost a second
  // copy of both inputs.
  const captions = useCaptions(stream, liveEventId !== null, clearNonce, liveEventId, translationOn);
  // Terminal frame seen -> close the stream. Captions already received stay in
  // useCaptions state, so the recap panel is unaffected.
  useEffect(() => {
    if (captions.phase === "ended") setStreamEnded(true);
  }, [captions.phase]);
  // After its last frames the server closes the app's audio socket; the relay
  // hook reads that close as a drop and reconnects, is refused, and settles at
  // `interrupted`. A meeting whose event_end has come is over, so a relay still
  // reconnecting or interrupted is stopped, once per meeting: the header then
  // shows no relay word and no Stop (a Stop over a meeting that has stopped
  // would be a lie). Re-armed by onStart and Clear.
  const serverEndStoppedRef = useRef(false);
  useEffect(() => {
    if (captions.phase !== "ended" || !sawLive) return;
    if (state !== "reconnecting" && state !== "interrupted") return;
    if (serverEndStoppedRef.current) return;
    serverEndStoppedRef.current = true;
    stop();
  }, [captions.phase, sawLive, state]);

  // Arvid Help (MEE-236): the `assist` frames off the SAME stream, beside
  // useCaptions and without touching it — one entry per askId, the latest
  // frame. Enabled on `liveEventId` like the captions, NOT on
  // captionStreamOpen, so the recap can still count the asks after event_end.
  const assists = useAssistFrames(stream, liveEventId !== null, liveEventId);
  // Asks the server never accepted (403 not enabled, 503 not configured, no
  // network): a LOCAL pseudo-frame per ask, `unavailable`, so the panel and
  // the module show the failure the way they show one the server reported.
  // Reset with the rest of the session state, in onStart and Clear.
  //
  // A pseudo-frame never masks a real answer: the server's TERMINAL frame for
  // the same askId wins outright (a POST whose response was lost to the
  // network may still have been taken — its `ready` arrives on the stream).
  // mergeAssist alone would let the terminal pseudo-frame replace it.
  const [localAssists, setLocalAssists] = useState<AssistFrame[]>([]);
  const allAssists = useMemo(
    () => localAssists.reduce(
      (acc, f) => (acc.some((x) => x.askId === f.askId && isTerminal(x)) ? acc : mergeAssist(acc, f)),
      assists,
    ),
    [assists, localAssists],
  );

  // Visual context (MEE-214): photos added to the running meeting, each
  // written beside the transcript as photo_NN.<ext> and recorded as one
  // capture-stamped line in visual.txt (the notes.txt shape). `live` is the
  // notes writer's expression, so both writers accept and flush over the
  // same window.
  //
  // The describer (slice 2) is built HERE and only here: it closes over the
  // gateway settings, the meeting's language, the caption history and the
  // details — the hook itself knows nothing of HTTP or captions. Rebuilt
  // every render (a closure, nothing more) so the tail it reads is the
  // latest; `context` is read at call time, the moment of the photo. The
  // pipeline's `ready` gates it (full build: the gateway URL and token): not
  // ready, there is nothing to describe with, and the hook writes `unavailable` (no describer
  // wired) — `failed` is reserved for a describer that ran and errored, and
  // meeting.json keeps the two apart for whoever reads it later.
  const describe = ready && yourLang !== null
    ? makeDescribeImage({
        baseUrl: serverUrl, token, lang: yourLang,
        context: () => ({ history: captions.history, name: details.name, topic: details.topic }),
        onTrace: (type, data) => { void traceRef.current?.log(type, data); },
      })
    : undefined;
  const visual = useVisualContext({
    sessionName: folderSeed, startedAt,
    live: state !== "disconnected" && captions.phase !== "ended",
    rootDir: ROOT,
    describe,
    onTrace: (type, data) => { void traceRef.current?.log(type, data); },
  });

  const meta: MeetingMetadata = {
    name: details.name,
    participants: details.participants,
    topic: details.topic,
    references: details.references,
    startedAt: startedAt ? startedAt.toISOString() : undefined,
    dual: dualMode,   // requested channel mode (matches the trace snapshot), not the realized `dual = themNode!==null`
    yourLang: yourLang ?? undefined,
    theirLang: dualMode ? (theirLang ?? undefined) : undefined,
    eventId: liveEventId ?? undefined,
    recordedBy: storage.RECORDED_BY,
    micDevice: devices.find((d) => d.deviceId === deviceId)?.label || undefined,
    // The index of the photos, never their descriptions (those are
    // visual.txt's). The metadata writer is disabled the moment the meeting
    // ends, by design, so its stop-flush says `pending` for a describe still
    // in flight — honestly, as of that write. beforeSync below then settles
    // the describe and AMENDS meeting.json from the settled entries before
    // the folder is planned, so the file that reaches the bucket carries the
    // outcome, not `pending` forever (arvid-brain reads it).
    // Capture-side records: `source` may be `screen` and `kind` may be set; core's writer passes them through unchanged.
    visuals: visualsProvenance(visual.entries) as MeetingVisual[],
    calendarEvent: calendar.calendarEvent ?? undefined,
    ...stampOf(stampSource, appVersion, { start: accountStart, made: true, visibility: team.meeting }),
  };
  const metadataHeader = metadataToHeader(meta);

  // Live, or a meeting that went live and was stopped while its caption
  // stream is still open: the server's stop flush sends its last finals after
  // the relay is already `disconnected`, up to event_end. `sawLive` keeps a
  // start that never went live from writing (one commit is disconnected with
  // the stream still open, before the never-live effect closes it).
  const transcriptEnabled = state === "live"
    || (sawLive && state === "disconnected" && captionStreamOpen);
  // What each sound writer says when its file is whole on disk; the voice files are removed only after both.
  const soundClosedRef = useRef<() => Promise<void>>(async () => {});
  const themSoundClosedRef = useRef<() => Promise<void>>(async () => {});
  const transcriptPath = useTranscriptSave(captions, folderSeed, startedAt, transcriptEnabled, ROOT, metadataHeader,
    (type, data) => { void traceRef.current?.log(type, data); });
  useSummarySave(captions.summaries, folderSeed, startedAt, liveEventId !== null, ROOT,
    (type, data) => { void traceRef.current?.log(type, data); });
  // Gated on `liveEventId !== null`, like summaries and NOT like the transcript's
  // `state === "live"`: translation chunks lag their source lines and keep
  // arriving through the post-Stop drain, after the relay is already down.
  useTranslationSave(captions, folderSeed, startedAt, liveEventId !== null, ROOT,
    (type, data) => { void traceRef.current?.log(type, data); });
  // Has this meeting gone live? `sawLive` is set in an effect, a render after the
  // commit that shows `live`, so the state itself counts too. Until then nothing
  // of the meeting is written under events/: a start stopped before it is live
  // leaves no folder, and the notes stay in the draft file.
  const wentLive = sawLive || state === "live";
  // `live` is the same expression the metadata hook uses, so the true->false
  // edge covers a clean Stop and the auto-end paths alike. The returned handle
  // gives the page a blur-flush and the sync a settle-before-plan hook.
  const notesSave = useNotesSave(notes, folderSeed, wentLive ? startedAt : null,
    state !== "disconnected" && captions.phase !== "ended", ROOT,
    NOTES_HOLDING_PATH, sawLive,
    (type, data) => { void traceRef.current?.log(type, data); });
  // enabled gates the meeting.json writer: only a meeting that went live writes.
  // It must go false the instant the
  // meeting ends so the hook finalizes the file before the reset below clears
  // `details`. Both end signals count: a clean Stop reaches state==="disconnected";
  // an auto/unclean end (STT death, max-duration) leaves the WS reconnecting but
  // the SSE sets phase==="ended". Either flips enabled false in the same commit.
  // End-of-meeting facts merged into the FINAL meeting.json write only. The
  // App's endedAt state lands a render after the hook's stop-flush, so it can
  // never reach the file itself (see useMeetingMetadataSave). The same Date is
  // the recap's end, so the card's length and the file's are one computation.
  const finalizeMeta = () => {
    const end = new Date();
    setEndedAt(end);
    return {
      endedAt: end.toISOString(),
      durationSeconds: startedAt
        ? Math.round((end.getTime() - startedAt.getTime()) / 1000)
        : undefined,
      // MEE-227: how much of the audio beside this file is digital silence
      // because the OS held the microphone. Same total-at-fire-time read as
      // the rollup, for the same reason — on an auto-end the episode is
      // still open. Always written, 0 included: absence and zero must not
      // read alike to whoever opens the folder later.
      //
      // It is a total AS OF THIS WRITE, not as of the last audio frame. On the
      // auto-end path `recordEnabled` (startedAt && state !== "disconnected")
      // is still true, so the mp3 keeps growing until the user presses Stop —
      // any mute in that tail is in the recording and in neither this number
      // nor the trace's. The alternative is holding meeting.json open past the
      // meeting's end, which is worse: the file exists to be final.
      micMutedSeconds: Math.round(micMutedMs(micMute, end.getTime()) / 1000),
      // Transcription was lost and had not come back when the meeting ended (the server ended it, or a side was still
      // down at Stop, as in Direct mode): the voice files are then kept (Rust reads this key). A gap that recovered
      // has cleared `sttDegraded` by then.
      ...(captions.endReason === "stt_lost" || captions.sttDegraded ? { transcriptLost: true } : {}),
    };
  };
  const metadataSave = useMeetingMetadataSave(meta, folderSeed, startedAt,
    wentLive && state !== "disconnected" && captions.phase !== "ended", ROOT, finalizeMeta,
    (type, data) => { void traceRef.current?.log(type, data); });
  // Reset metadata to default once the meeting is over (Stop or auto-end) so the
  // next meeting starts clean — what the user expects. Declared AFTER the save
  // hook so its stop-flush (final write + folder unpin) runs first; clearing
  // `details` then cannot reach the finished meeting.json. Blip-safe: a reconnect
  // sets neither state==="disconnected" nor phase==="ended". Fires once per
  // meeting (resetArmedRef), re-armed by onStart. NOT reset on Start (PR #23).
  const resetDetails = () => setDetails(DEFAULT_DETAILS);
  // The manual "Clear" button: full clean slate for the next meeting. Resets the
  // metadata fields, wipes the captions panel (captions/recap), clears the notes
  // panel, and drops the finished-session state (startedAt) so the Notes panel,
  // recap, and the header's "Open folder" — all keyed off the previous session — go
  // away. The per-meeting files already on disk are untouched (the save hooks are
  // append/single-shot, so emptying these arrays writes nothing). Kept separate
  // from resetDetails so the AUTOMATIC meeting-over reset stays metadata-only and
  // never wipes the recap the user wants to read.
  const onClearAll = () => {
    resetDetails();
    // Re-arm the prep cycle: a fresh page can build a new draft, and its header
    // must be allowed to persist again.
    setSawLive(false);
    sawLiveRef.current = false;
    draftMetaClearedRef.current = false;
    serverEndStoppedRef.current = false;
    setClearNonce((n) => n + 1);
    setNotes([]);
    // The server's frames reset with `liveEventId` below; the local
    // pseudo-frames have no eventId to key on and would otherwise outlive the
    // meeting they belong to, in the panel and on the bus.
    setLocalAssists([]);
    setStartedAt(null);
    setEndedAt(null);
    setRecapDismissed(false);
    setEndedName("");
    // Detach the just-ended event's SSE stream so a late reconnect/replay can't
    // repopulate the panel we just cleared. Sticks: the liveEventId effect only
    // re-sets on a new eventId or state==="connecting", neither true at Clear.
    setLiveEventId(null);
    setAssistEnabledLatched(false);   // the meeting the latch was for is gone with its id
  };
  const resetArmedRef = useRef(true);
  // "Over" must mean a meeting that actually went LIVE and then ended — NOT the
  // brief window right after Start, nor a FAILED connect (which goes
  // "connecting" → back to "disconnected"); either would otherwise wipe the
  // metadata the user just entered. sawLiveRef latches only on the genuine
  // "live" signal (relay handshake complete); onStart clears it.
  const sawLiveRef = useRef(false);
  // Mirrored into STATE (declared above) as well as the ref, because the
  // draft-clearing logic has to react to it and a ref mutation doesn't
  // re-render. Same latch condition: only the genuine "live" signal counts, so
  // a 401 or any other failed connect never looks like a meeting that happened.
  useEffect(() => {
    if (state === "live") { sawLiveRef.current = true; setSawLive(true); }
  }, [state]);
  // The languages of a Start count as used the first time that meeting is live, and not again when it reconnects.
  const startedWith = useRef<string[] | null>(null);
  useEffect(() => {
    if (state !== "live" || startedWith.current === null) return;
    myLanguages.used(startedWith.current);
    startedWith.current = null;
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  // A start that left `disconnected` and came back to it without ever being live
  // is not a meeting: the page is as before Start (details and notes stay). The
  // ref is cleared by onStart and set only by a commit whose state is not
  // `disconnected`, so the commit of Start itself never counts.
  const startLeftIdleRef = useRef(false);
  useEffect(() => {
    if (state !== "disconnected") { startLeftIdleRef.current = true; return; }
    if (!startLeftIdleRef.current || sawLiveRef.current) return;
    startLeftIdleRef.current = false;
    setStartedAt(null);
  }, [state, startedAt]);
  // A start that got an eventId but never reached `live` ends in endEvent()
  // (Cancel, the 45s start watchdog, or an unclean close before live), which
  // DELETEs the server event and sets eventId back to null with the state at
  // `disconnected` — matching NEITHER branch of the liveEventId effect above, so
  // liveEventId survives with streamEnded false. Two consequences: the SSE keeps
  // retrying against an event that no longer exists (the 2026-08-05 wake-the-
  // gateway loop this flag exists to stop), and captionStreamOpen stays true, so
  // the Settings gateway stays locked. meetingOver needs sawLive, so "Clear"
  // never renders to clear it; the stream is closed here instead.
  useEffect(() => {
    if (liveEventId !== null && eventId === null && state === "disconnected" && !sawLiveRef.current) {
      setStreamEnded(true);
    }
  }, [state, eventId, liveEventId]);
  const meetingOver = startedAt != null && sawLiveRef.current &&
    (state === "disconnected" || captions.phase === "ended");
  useEffect(() => {
    if (meetingOver && resetArmedRef.current) {
      resetArmedRef.current = false;
      setEndedName(details.name.trim());
      resetDetails();
      calendar.clear();
    }
  }, [meetingOver]);
  // One end-of-meeting rollup. Without counts, a session that produced NOTHING
  // is byte-identical in the trace to one that was simply quiet (MEE-124).
  // Fires at most once per meeting (rollupDoneRef), re-armed by onStart.
  const rollupDoneRef = useRef(false);
  // The ref is the synchronous once-only latch; this mirrors it as STATE so the
  // status report below can key on it (the shell's `busy` holds until the
  // rollup has fired — see the drain block before reportStatus).
  const [rollupDone, setRollupDone] = useState(false);
  const emitRollup = useCallback(() => {
    if (rollupDoneRef.current) return;
    rollupDoneRef.current = true;
    setRollupDone(true);
    void traceRef.current?.log("meeting_end", {
      // Clamped: `endReason` is whatever string the server put in the event_end
      // frame — useCaptions stores it verbatim and nothing client-side bounds
      // it. Free-form server text must never reach a customer's disk.
      reason: clampEndReason(captions.endReason),
      finals: captions.finalsCount,
      // Count of TARGET LANGUAGES that have a translation, NOT a count of
      // translations produced — `captions.translations` is
      // `Record<lang, latestText>`. Naming this field `translations` invited
      // reading a healthy 2-language meeting's `translations: 2` as "the
      // translation pipeline only produced 2 lines" (Minor 5, MEE-124 review).
      translationLangs: Object.keys(captions.translations).length,
      // What the SERVER delivered, counted before dedup and before the
      // translate toggle. translationLangs alone cannot tell "no frames came"
      // from "frames came and we dropped them", and a whole session was spent
      // on the wrong side of that ambiguity (MEE-137). frames > 0 with langs 0
      // is a client bug; frames 0 is upstream of the client.
      translationFrames: captions.translationFrames,
      summaries: captions.summaries.length,
      // Degrade EPISODES, not the boolean: `sttDegraded` can end the meeting
      // false after a mid-meeting recover, which is indistinguishable from a
      // meeting that never lost anything — the same two-worlds ambiguity
      // translationFrames exists to break. >0 means the server reported STT
      // loss at some point and this transcript may be missing speech; the
      // live banner is gone by the time anyone asks, so the answer has to be
      // on disk (MEE-159).
      sttDegradedEpisodes: captions.sttDegradedEpisodes,
      // Seconds the OS had the microphone (MEE-227). A TOTAL read at fire
      // time, not `micMute.closedMs`: on the auto-end path the relay is still
      // live and the mic still acquired, so the hook has not closed the
      // current episode and `closedMs` would silently under-report exactly
      // the meeting most likely to have gone wrong. >0 means this side's
      // recording contains at least that much digital silence — "at least",
      // because recording can outlive this line on an auto-end (see the same
      // field in finalizeMeta).
      micMutedSeconds: Math.round(micMutedMs(micMute, Date.now()) / 1000),
      // Orphan-interim drops (MEE-188): how often a non-final source line was
      // overwritten by a much shorter same-leg interim — words visible on
      // screen that no final ever committed. >0 with healthy finalsCount
      // points at the upstream endpointer, not the client.
      orphanInterimDrops: captions.orphanInterimDrops,
    });
  }, [captions.endReason, captions.finalsCount, captions.translations,
      captions.translationFrames, captions.summaries,
      captions.sttDegradedEpisodes, captions.orphanInterimDrops, micMute]);

  // Prefer the real end-of-stream — `captions.phase === "ended"`, the
  // server's event_end frame, which arrives only after its summary drain —
  // over firing the instant `meetingOver` goes true. On the healthy Stop
  // path the SSE stream stays open for up to ~15s after Stop while that
  // drain is still landing, so firing on `meetingOver` alone reported
  // `summaries: 0` and an incomplete `finals` count on essentially every
  // clean stop — the opposite of what this rollup exists to catch (MEE-124
  // review, finding 2). Fall back to a timer only once the relay is down and
  // `ended` never arrives (the SSE stream died or the frame was lost) — the
  // case this rollup most exists for.
  const ROLLUP_FALLBACK_MS = 20_000;
  useEffect(() => {
    // `!meetingOver` MUST be checked first. `onStart` re-arms rollupDoneRef and
    // opens the new session's trace file SYNCHRONOUSLY, before React commits —
    // so on the very first render of meeting 2, `meetingOver` has already
    // flipped true→false (sawLiveRef was cleared synchronously too) while
    // `captions.phase` is STILL "ended", stale from meeting 1: useCaptions does
    // reset per event DURING render, but that reset keys on the `liveEventId`
    // we pass it, and `liveEventId` still holds meeting 1's id here — the new
    // server eventId only lands later, via the effect that sets it during the
    // connecting window. Checking `phase === "ended"` first (as this used to)
    // fires emitRollup() on that stale value — replaying meeting 1's counts
    // into meeting 2's brand-new trace file — AND consumes the once-per-meeting
    // latch, so meeting 2 never gets its own rollup (MEE-124 final review,
    // finding 1: reachable by Start -> Stop -> Start again without Clear).
    if (!meetingOver) return;
    if (captions.phase === "ended") { emitRollup(); return; }
    const t = setTimeout(emitRollup, ROLLUP_FALLBACK_MS);
    return () => clearTimeout(t);
  }, [meetingOver, captions.phase, emitRollup]);
  // Record the captured audio beside the transcript, scoped to the meeting's
  // folder. Single-stream → audio_source.mp3 (mic+system mix, as before). Dual
  // capture → two files: audio_you.mp3 (mic) + audio_them.mp3 (system/remote).
  const recordEnabled = startedAt !== null && state !== "disconnected";
  useAudioRecord(
    audioNode, folderSeed, startedAt, recordEnabled, ROOT,
    dual ? "audio_you.mp3" : "audio_source.mp3",
    (type, data) => { void traceRef.current?.log(type, data); },
    soundClosedRef,
  );
  useAudioRecord(
    themNode, folderSeed, startedAt, dual && recordEnabled, ROOT, "audio_them.mp3",
    (type, data) => { void traceRef.current?.log(type, data); },
    themSoundClosedRef,
  );

  // Session phase, derived. The distinction that matters is NOT live vs
  // not-live but "has this meeting ever been confirmed live" — because a drop
  // AFTER going live must keep the meeting view (it usually recovers in
  // seconds), while a start that was never confirmed must not look like a
  // meeting at all.
  //
  // `sawLive` latches only on the genuine `state === "live"` signal (see the
  // effect above) and is cleared by onStart/onClearAll, so it is exactly the
  // right latch. Before MEE-123 this read `state !== "disconnected"`, which made
  // `connecting` render as a running session: on 2026-08-12 the app sat there
  // for 14m38s looking like it was recording.
  const starting = state !== "disconnected" && !sawLive;
  const inSession = state !== "disconnected" && sawLive;
  const isLiveOrFinalizing = inSession || captions.phase === "finalizing";
  const folderName = startedAt ? eventFolderName(folderSeed, startedAt) : null;
  // Arvid keeps no voice files: removed once the meeting is over and its transcript is saved (the hook decides when).
  const { pending: voiceFilesPending } = useVoiceFilesRemoval({
    meetingOver, state, folderName, rollupDone,
    writers: () => [soundClosedRef.current(), themSoundClosedRef.current()],
    trace: (type, data) => { void traceRef.current?.log(type, data); },
    appTrace: (type, data) => { void lifecycleLog(type, data); },
  });
  // An Arvid account meeting's folder carries a mark with its event id (the full build: nothing).
  // After a clean end it also tells the platform the text is saved (the full build: nothing).
  useAccountFolder({
    folderName: wentLive ? folderName : null, eventId: liveEventId, rootDir: ROOT,
    ended: captions.phase === "ended", history: captions.history,
    over: meetingOver || (state === "disconnected" && !sawLiveRef.current),
    onTrace: (type, data) => { void traceRef.current?.log(type, data); },
  });

  // assist.txt (MEE-236): one record per TERMINAL ask, appended. Down here
  // rather than beside the other writers because it takes the folder PATH the
  // other modules' asks also use, not (folderSeed, startedAt) to derive one.
  // Gated on `captionStreamOpen`, NOT on `liveEventId !== null` like the
  // frames: at the next meeting's Start there is one commit where
  // `folderName` is already the new folder while `assists` still holds the
  // previous meeting's frames (`liveEventId` moves in a later effect, once the
  // new eventId lands) — with the frames' gate the old asks would be appended
  // to the new assist.txt. captionStreamOpen is false across that window, and
  // by the time the new stream opens `liveEventId` has changed and the frames
  // were reset during render. Nothing arrives after the stream closes, so the
  // narrower gate loses no record.
  //
  // `&& sawLive` covers the meeting that ended WITHOUT an event_end frame —
  // the gateway-unreachable-after-live case: the stream never closed, so
  // captionStreamOpen is STILL true at the next Start (only Clear ends it),
  // and the commit above would append the old records to the new folder.
  // sawLive is false from onStart until the new stream goes live, so that
  // commit writes nothing; when `live` reopens the gate the frames have long
  // been reset with the new eventId. A terminal frame that lands in the
  // starting gap of a meeting (eventId set, not yet live) is not lost: the
  // effect re-runs when `enabled` flips true and writes it then.
  useAssistSave(allAssists, folderName ? `${ROOT}/${folderName}` : null, captionStreamOpen && sawLive,
    (type, data) => { void lifecycleLog(type, data); });

  // --- Per-session diagnostic trace: arvid-capture/logs/<session>.jsonl ---
  // Separate from the event folder. Captures sidecar status (started/stopped/
  // error, emitted by the Rust system-audio task) + relay lifecycle, so a silent
  // capture failure (e.g. the them-side garble in MEE-34) leaves a forensic
  // trail. Best-effort — never throws into the capture path.
  // The writer itself is opened in onStart(), NOT here — see openSessionTrace().
  // This effect only owns the sidecar listener; it forwards into whatever writer
  // is current.
  useEffect(() => {
    if (!folderName || !startedAt) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void (async () => {
      const un = await listen<string>("meeting:system_status", (e) => {
        let payload: unknown = e.payload;
        try { payload = JSON.parse(e.payload); } catch { /* keep raw string */ }
        void traceRef.current?.log("system_audio", payload);
      });
      if (disposed) { un(); return; }
      unlisten = un;
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderName, startedAt]);

  /** Open this session's trace file and make it current.
   *
   *  Called from onStart(), BEFORE start() — not from an effect. `start()`
   *  emits its first `startup_step` synchronously, before React commits, so an
   *  effect-opened writer is still the PREVIOUS session's at that moment: the
   *  `create_event enter` line was filed one session late, or dropped outright
   *  on the first session after launch, leaving an `ok` with no `enter`. Found
   *  on 0.0.39's first live run (MEE-122 finding 7).
   *
   *  The previous session's writer is closed here rather than by an effect
   *  cleanup, which also stops its heartbeat interval. That closing line is
   *  `trace_closed`, NOT session_end — it lands whenever the next session
   *  starts, which can be long after the meeting ended. The real end is the
   *  `relay_state disconnected` line. */
  function openSessionTrace(at: Date, seed: string) {
    const previous = traceRef.current;
    traceRef.current = null;
    void previous?.close();
    const tw = openTrace(eventFolderName(seed, at));
    traceRef.current = tw;
    // appVersion is the DMG version (getVersion() -> tauri.conf.json). The
    // trace is the file an operator sends in when something breaks; without
    // this it cannot answer "which build are you on?" (MEE-122 finding 5).
    void tw.log("session", {
      // `translateTo` rides here beside dualMode because without it
      // `translationLangs: 0` is ambiguous — off-by-setting and
      // broken-in-flight look identical in the rollup (MEE-137). Since MEE-158
      // the pair also records WHY translation was off: no target picked, or a
      // target picked on a mono meeting, which never translates.
      eventName: seed, dualMode, translateTo: account ? null : translateTo, yourLang, theirLang,
      appVersion: appVersion ?? "unknown",
    });
  }

  // Close the last session's trace on unmount, so its heartbeat interval does
  // not outlive the app. Session-to-session closing is openSessionTrace's job.
  useEffect(() => () => {
    const tw = traceRef.current;
    traceRef.current = null;
    void tw?.close();
  }, []);

  // The shell's own events land in THIS trace — a `set_busy` that failed (from
  // then on ⌘Q and close act on a stale registry, the shape of the 2026-09-07
  // no-quit hang), the quit being armed, `quit_app` about to be invoked. It is
  // the file an operator sends in, and the shell owns no file. The handler
  // RETURNS the write's promise: before `quit_app` the shell awaits it (capped),
  // so that line cannot be lost to the exit it announces. Before a session
  // opens the writer, the app-level trace takes it (MEE-224) — a `set_busy`
  // that fails at mount is on record, not dropped.
  useEffect(
    () => onDiagnostic((d) => lifecycleLog(`shell_${d.type}`, d.data ?? {})),
    [onDiagnostic, lifecycleLog],
  );

  // Mirror relay lifecycle into the active trace (no-op until it opens).
  useEffect(() => {
    void traceRef.current?.log("relay_state", { state });
    // Session over → stop the ticking. The writer stays open (post-meeting sync
    // still writes here) and those writes prove liveness on their own, so the
    // heartbeat has nothing left to add. Without this an idle app appends a
    // line a minute forever. NB "interrupted" deliberately keeps ticking: the
    // user can still hit Retry on this same writer, and that state is visible
    // and acted on rather than walked away from.
    if (state === "disconnected") traceRef.current?.stopHeartbeat();
  }, [state]);
  // `error` / `warning` are NOT mirrored into the trace. Both can carry raw
  // server text — a create-event response body, a server diagnostic frame —
  // and writing it to a file that syncs to the bucket leaks whatever the
  // server put in it (URLs, token fragments, customer content). Every source
  // of them is traced classified at the hook instead: `startup_step at:error`
  // with a status code, the watchdog's own `at:fired` line, and the
  // `ws server_error` / `ws server_warning` markers (MEE-139).

  // An ask still `looking` at Stop (MEE-236). `meetingOver` flips on the
  // relay's `disconnected`, but the caption stream stays open for the server's
  // drain, and an in-flight ask can still be answered on it — the server's
  // drain is bounded at 15 s and its finalize at 25 s, so a terminal frame can
  // land up to ~40 s after Stop. planFolderSync is NAME-keyed (a file already
  // in the sync marker is never re-uploaded, however it changed), so the first
  // post-meeting sync is the ONLY moment the bucket's assist.txt can be made
  // complete: a record appended after that sync planned the file never
  // reaches the bucket, and the assistsCount trailing pass cannot help — it
  // re-plans by name too. So beforeSync waits, like it waits for the notes
  // flush, until no non-terminal ask remains in `allAssists` OR the stream has
  // closed (event_end: nothing more will arrive), capped at 45 s — the
  // server's 40 s plus slack — so a stream that died with an ask open cannot
  // hold the sync (and the quit drain behind it) forever. Latest values via
  // the ref (assigned during render, like liveEventIdRef); the waiters are
  // released by the effect on the settled edge.
  const ASSIST_SETTLE_MAX_MS = 45_000;
  const asksSettled = !captionStreamOpen || allAssists.every(isTerminal);
  const asksSettledRef = useRef(asksSettled);
  asksSettledRef.current = asksSettled;
  const askWaitersRef = useRef(new Set<() => void>());
  useEffect(() => {
    if (!asksSettled) return;
    const waiters = [...askWaitersRef.current];
    askWaitersRef.current.clear();
    for (const release of waiters) release();
  }, [asksSettled]);
  const awaitAsksSettled = () => new Promise<void>((resolve) => {
    if (asksSettledRef.current) { resolve(); return; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(timer);
      askWaitersRef.current.delete(release);
      resolve();
    };
    timer = setTimeout(release, ASSIST_SETTLE_MAX_MS);
    askWaitersRef.current.add(release);
  });

  // Sync the meeting folder to the customer's bucket: a launch sweep for
  // anything left over from a previous session, an end-of-meeting upload, and
  // a trailing pass while summaries keep landing over SSE. Off entirely until
  // both serverUrl and token are set.
  const { status: syncStatus, syncLibraryFolder, syncFolderNow } = useMeetingSync({
    baseUrl: serverUrl, token, rootDir: ROOT, appVersion,
    folderName, meetingOver, summariesCount: captions.summaries.length,
    // The second trailing-pass key (MEE-236): an answer that lands after the
    // end-of-meeting upload re-syncs the folder so assist.txt reaches the
    // bucket whole, the way a late summary does.
    assistsCount: allAssists.filter(isTerminal).length,
    enabled: serverUrl !== "" && token !== "",
    // The launch sweep fires before any meeting: its lines go to the app-level
    // trace until a session opens (MEE-224).
    onTrace: (kind, data) => { void lifecycleLog(kind, data); },
    // Settle the debounced notes write BEFORE the folder is planned. planFolderSync
    // is presence-keyed — once notes.txt is in the sync marker it is never
    // re-uploaded even after it changes — so a write still pending when
    // meetingOver flips would strand a stale copy in the bucket permanently.
    // The visual writer settles here for the same reason, with one more
    // hazard: a photo taken in the last seconds whose description is still in
    // flight. `settle` waits for it (capped inside the drain) and then writes,
    // so the line that reaches the bucket is the real one, not "(description
    // pending)". And meeting.json — finalized on the render the meeting
    // ended, before that description could exist — is AMENDED from the
    // settled entries, on the stop-flush's own write chain, so the two files
    // agree before either is planned. And the asks: an ask still `looking` at
    // Stop is waited for (capped — see awaitAsksSettled above), in parallel
    // with the other two, so assist.txt is planned settled. None of the four
    // promises rejects.
    beforeSync: async () => {
      const [, entries] = await Promise.all([notesSave.flush(), visual.settle(), awaitAsksSettled()]);
      // Capture-side records, as above: core's writer passes `screen` and `kind` through.
      await metadataSave.amend({ visuals: visualsProvenance(entries) as MeetingVisual[] });
    },
  });

  // The meeting bus (MEE-236): what the assist module — which may import
  // nothing of this module (rule 2) — learns of the meeting, through the shell.
  // (a) The current meeting, for exactly the window the caption stream is
  // open — the same window the Settings lock and the assist.txt writer key on
  // — and null otherwise. Set every commit; the bus compares by field and
  // notifies on a change only, so a consumer sees ONE non-null ref per
  // meeting, then null. `assistEnabled` is the LATCH (see it beside
  // `liveEventId`), not the relay's flag: endEvent clears the relay's at
  // Stop, before event_end, and the module decides on this field before it
  // POSTs — the raw flag made an enabled account read "not enabled" for the
  // whole drain.
  useEffect(() => {
    meeting.setCurrent(
      captionStreamOpen && liveEventId && folderName && startedAt
        ? { eventId: liveEventId, folderName, startedAt: startedAt.toISOString(), assistEnabled: assistEnabledLatched }
        : null,
    );
  }, [meeting, captionStreamOpen, liveEventId, folderName, startedAt, assistEnabledLatched]);
  // (b) Every frame mergeAssist ACCEPTED, once, keyed on the frame's IDENTITY:
  // mergeAssist places a new object exactly when it accepts a frame and keeps
  // the old one otherwise, so "same object as last published" is "already
  // published", and a `looking` that arrives after a terminal (never
  // accepted) is never on the bus. Identity, not (askId, status): a spoken
  // ask's second `looking` — the one that carries the question — is a frame
  // the module needs. `type` is spread LAST so it wins over anything a frame
  // might carry under that key (none does today; the order keeps that true —
  // parseAssistFrame on the other side keys on it). The map is one event's:
  // it is emptied when `liveEventId` moves — the moment useAssistFrames
  // empties the frames — and deliberately NOT in onStart: onStart's
  // setLocalAssists([]) re-keys `allAssists` in a commit where `assists`
  // still holds the previous meeting's frames (the same window the writer's
  // gate above exists for), and an empty map there would publish every one
  // of them a second time.
  const publishedRef = useRef(new Map<string, AssistFrame>());
  const publishedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (publishedForRef.current !== liveEventId) {
      publishedForRef.current = liveEventId;
      publishedRef.current = new Map();
    }
    for (const f of allAssists) {
      if (publishedRef.current.get(f.askId) === f) continue;
      publishedRef.current.set(f.askId, f);
      meeting.publish({ ...f, type: "assist" });
    }
  }, [allAssists, meeting, liveEventId]);
  // (c) The syncer: a standalone ask's folder lands under this module's
  // events root and syncs on the MEETING leg, through the same hook. Declared
  // after useMeetingSync so `syncFolderNow` exists; read through a ref
  // because the hook re-creates it every render, and re-registering the slot
  // on every caption would be churn for nothing.
  const syncFolderNowRef = useRef(syncFolderNow);
  syncFolderNowRef.current = syncFolderNow;
  useEffect(
    () => meeting.registerSyncer((folder) => syncFolderNowRef.current(folder, "meeting")),
    [meeting],
  );
  // Import-completion sync trigger (MEE-67): declared after useMeetingSync so
  // syncLibraryFolder exists to wire in below. Nothing between the old call
  // site (top of the component) and here reads uploadJobs/uploadSubmit/
  // uploadAppendJob — both consumers (Upload tab, From-a-link tab) render
  // further down — so moving the hook call this far is side-effect-free.
  // Kind-aware since MEE-146: an Upload-tab job (meeting.json) syncs on the
  // MEETING leg; from-link imports (import.json) stay on the library leg.
  const { jobs: uploadJobs, submit: uploadSubmit, appendJob: uploadAppendJob } =
    useUploadJobs(serverUrl, token, {
      appVersion,
      onImportComplete: (folder, kind) => {
        meeting.folderComplete(folder);
        syncFolderNow(folder, kind);
      },
      // App trace (MEE-207): the upload path used to leave no line at all.
      onTrace: (type, data) => { void lifecycleLog(type, data); },
    });

  // Added sound files: one module beside the meeting, which never touches the live meeting's state. A folder it saved or
  // finished is told to the index; a finished one is also synced.
  const addedFiles = useAddedFiles({
    appVersion: appVersion ?? "",
    recording: starting || isLiveOrFinalizing,
    onTrace: (type, data) => { void lifecycleLog(type, data); },
    changed: (folder, done) => {
      meeting.folderComplete(folder);
      if (done) syncFolderNow(folder, "meeting");
    },
  });

  // What the Meetings screen may know of them, through the meeting bus: states, Try again, the sound's name, the pay button.
  useEffect(() => {
    if (addedFiles === null) return;
    const { state, look, list, subscribe, tryAgain, sound } = addedFiles;
    return meeting.registerAddedFiles({ state, look, list, subscribe, tryAgain, sound, topUp: () => { void openAccountBilling(); } });
  }, [addedFiles, meeting]);

  const addDraft = useAddDraft({ added: addedFiles, usualLang: myLanguages.usual, onLanguageUsed: (code) => myLanguages.used([code]), ready: account });
  // A file dropped on any screen: stopped always; a sound file opens the Add page with the whole drop.
  useDropAnywhere(addedFiles !== null, (files) => {
    void addDraft.dropped(files).then((way) => { if (way === "open") navigate({ module: "capture", params: { view: "file" } }); });
  });

  // The camera (MEE-226). The viewfinder is MAIN's, never the panel's:
  // acquiring a camera in the panel webview permanently mutes the microphone
  // main holds (measured, Step 0). The panel only asks, over `panel:camera`.
  // Keep does NOT cross the bridge either — it calls addImage directly, so a
  // camera frame takes the same path a paste does and the wire can go on
  // refusing `"camera"`. `enabled` is the strip's own `imagesEnabled`: when it
  // goes false the hook closes the sheet WITHOUT restoring main, because Rust
  // is showing main for the recap at that moment.
  const cameraEnabled = inSession && !meetingOver;
  const camera = useCamera({
    enabled: cameraEnabled,
    onKeep: (bytes) => visual.addImage(bytes, "image/jpeg", "camera"),
    visuals: visual.entries,
    onTrace: (type, data) => { void lifecycleLog(type, data); },
  });
  // The larger view of every image of the meeting, rendered below like the
  // camera sheet so it shows over every route.
  const [imagesViewOpen, setImagesViewOpen] = useState(false);
  // A screenshot of an area of the screen, under the camera's gate. Rust does
  // the work and moves the windows; a taken picture lands through addImage.
  const screenshot = useScreenshot({
    enabled: cameraEnabled,
    addImage: visual.addImage,
    onTrace: (type, data) => { void lifecycleLog(type, data); },
  });
  // The system-wide key for the same screenshot, held only while the meeting runs.
  const shortcut = useScreenshotShortcut({
    enabled: cameraEnabled,
    onPress: () => { void screenshot.take("shortcut"); },
    onTrace: (type, data) => { void lifecycleLog(type, data); },
  });

  // Hiding the floating panel by hand (its Hide button, or the panel key): main holds the fact, both windows follow.
  const panelHide = usePanelHide({
    shown: state !== "disconnected",
    onTrace: (type, data) => { void lifecycleLog(type, data); },
  });

  // The floating meeting panel (MEE-212) is a VIEW of this component's state
  // in a second webview. Everything it shows is projected from values already
  // in scope here; everything it can do comes back as one of three handlers.
  // A panel note is appended to `notes` HERE so useNotesSave stays the single
  // writer of notes.txt — the panel holds no notes state and no fs capability.
  // A panel photo (MEE-214 slice 3) goes to the same `addImage` the main
  // window's strip calls, so useVisualContext stays the single owner of the
  // file, the describer and visual.txt; the bridge acks each one and traces
  // its size, because a photo is the first payload the bridge has carried
  // that is not a sentence (panelBridge.ts, the panel:visual section).
  // An Arvid Help ask (MEE-236) is POSTed to the server from HERE: the panel
  // has no http and no token, and the server answers on this meeting's caption
  // stream, which only this webview reads. Only while that stream is open
  // (`captionStreamOpen`): after event_end there is nobody to answer, and a
  // POST would only earn a 404. The ref is for the response, which lands
  // later: a refusal that belongs to a meeting that is no longer the current
  // one — Clear or a new Start — must not resurrect a pseudo-frame for it.
  const liveEventIdRef = useRef(liveEventId);
  liveEventIdRef.current = liveEventId;
  const assistantLinks = useOpenInLinks({
    phase: derivePhase({ state, sawLive, captionsPhase: captions.phase }),
    startedAt, title: details.name, t, locale,
  });
  const liveNotes = useLiveNotes({
    phase: derivePhase({ state, sawLive, captionsPhase: captions.phase }),
    meetingId: wentLive && folderName ? folderName : null,
  });
  // Built once per read, so a keystroke in a line hands the sheet's boxes the same entries again.
  const sheet = useMemo(() => (liveNotes.notes ? assistantEntries(liveNotes.notes, startedAt) : null), [liveNotes.notes, startedAt]);
  usePanelBridge(
    { state, sawLive, captionsPhase: captions.phase, legStatus, degradedLegs: captions.sttDegradedLegs,
      micMuted: micMute.muted,
      dual, startedAt, name: details.name, folderSeed, eventId: liveEventId,
      source: captions.source, history: captions.history, notes, visuals: visual.entries,
      assistEnabled: assistEnabledLatched, assists: allAssists, screenshotsRead: SCREENSHOTS_READ,
      panelHideKey: panelHide.key, assistants: assistantLinks.assistants,
      assistantChosen: assistantLinks.chosen, sheet, team: team.during },
    { onStop: stop, onTeam: team.change,
      onNote: (text) => setNotes((prev) => [...prev, { id: crypto.randomUUID(), at: new Date(), text }]),
      onCamera: camera.open,
      onScreenshot: () => { void screenshot.take("panel"); },
      // Main comes forward as for the camera; the view's Close never hides it.
      onOpenImages: () => {
        if (visual.entries.length === 0) return;
        void invoke("main_present").catch(() => {});
        setImagesViewOpen(true);
      },
      onVisual: visual.addImage,
      onAsk: (ask) => {
        if (!captionStreamOpen || !liveEventId) return;
        const askedEventId = liveEventId;
        const body = ask.mode === "span"
          ? { askId: ask.askId, t0: ask.t0, t1: ask.t1, sentAt: Date.now() }
          : { askId: ask.askId, text: ask.text };
        void postEventAsk(serverUrl, token, askedEventId, body).then((out) => {
          // The mode and the outcome KIND (plus the code on a bare http error)
          // — never the question, which is the customer's content.
          void lifecycleLog("assist_ask", {
            mode: ask.mode, outcome: out.kind, ...(out.kind === "http" ? { status: out.status } : {}),
          });
          // Not accepted: the server will send no frame for this askId, so the
          // failure is shown from here — a pseudo-frame the panel, the module
          // and assist.txt all read as any other `unavailable`. Unless the
          // meeting it was asked in is no longer the current one.
          if (out.kind !== "accepted" && liveEventIdRef.current === askedEventId) {
            setLocalAssists((prev) => mergeAssist(prev, {
              askId: ask.askId, status: "unavailable", ts: Date.now() / 1000,
              question: ask.mode === "text" ? ask.text : "",
            }));
          }
        });
      },
      onOpenAssist: () => navigate({ module: "assist" }),
      onHide: panelHide.hide,
      onOpenInAssistant: assistantLinks.open,
      onTrace: (type, data) => { void lifecycleLog(type, data); } },
  );

  function onStart() {
    // The box does not let a start come without its languages; any other way in gets nothing started.
    const theirs = dualMode ? theirLang : undefined;
    if (yourLang === null || theirs === null) return;
    startedWith.current = theirs === undefined ? [yourLang] : [yourLang, theirs];
    resetArmedRef.current = true;   // re-arm the once-per-meeting metadata reset
    sawLiveRef.current = false;     // a fresh meeting hasn't gone live yet
    startLeftIdleRef.current = false;
    draftMetaClearedRef.current = false;   // this start's draft header is emptied when it goes live
    setSawLive(false);
    const seed = sessionSeed;       // the name as typed now; folderSeed is still the last meeting's
    setFolderSeed(seed);
    rollupDoneRef.current = false;  // re-arm the once-per-meeting end rollup
    setRollupDone(false);
    serverEndStoppedRef.current = false;  // re-arm the once-per-meeting stop after a server end
    setLocalAssists([]);            // the server's frames reset with liveEventId; these have no id to key on
    const at = new Date();
    setStartedAt(at);
    team.latch();
    setEndedAt(null);
    setRecapDismissed(false);
    setEndedName("");
    // BEFORE start(): its first startup_step is emitted synchronously, so the
    // writer has to be current already. Same instant `startedAt` is set, and
    // derived from the same Date, so the trace file and the event folder can
    // never disagree.
    openSessionTrace(at, seed);
    calendar.linkAtStart();
    // NB: do NOT reset `details` here — the user fills the metadata fields in the
    // setup view BEFORE clicking Start, so clearing on Start would wipe exactly
    // what they just entered. Metadata persists like `name` (visible + editable
    // in the form); it is not silently carried, so cross-meeting reuse is the
    // user's choice, not a bug.
    void start({
      baseUrl: serverUrl,
      customerToken: token,
      eventName: seed,
      sourceLang: yourLang,
      // Empty unless the translate gate is open — an empty list is the wire
      // signal for "run no translation pipeline". `sourceLang` is NOT part of
      // this: it selects the STT recogniser and is always sent.
      targetLanguages: translationTargets,
      ...(theirs !== undefined ? { sourceLanguages: { you: yourLang, them: theirs } } : {}),
      pipeline: "meeting",
      audioSource: { kind: "meeting", deviceId, includeMic: true },
      // Capture is the dual-side app — opt in (per the user's where-the-meeting-is choice)
      // so a server dual_capture:true splits you/them here. The broadcaster
      // omits this entirely, so its meeting capture always stays mono.
      allowDual: dualMode,
    });
  }

  async function openFolder() {
    if (!folderName) return;
    let full = "(unresolved)";
    try {
      const dir = await documentDir();
      const sep = dir.endsWith("/") ? "" : "/";
      full = `${dir}${sep}${ROOT}/${folderName}`;
      await openPath(full);
    } catch (e) {
      console.warn("[openFolder]", full, e);
    }
  }

  const showRecap =
    captions.phase === "ended" && !recapDismissed && folderName !== null;
  const durationSeconds =
    startedAt && endedAt ? Math.round((endedAt.getTime() - startedAt.getTime()) / 1000) : 0;
  // Whether Meetings can open the meeting the recap is about: only while "Index my meetings" is on. Asked each time the
  // recap opens; until the answer, the recap offers the folder as its main way on.
  const [recapHasPage, setRecapHasPage] = useState(false);
  useEffect(() => {
    if (!showRecap) { setRecapHasPage(false); return; }
    let live = true;
    void meetingHasPage().then((has) => { if (live) setRecapHasPage(has); });
    return () => { live = false; };
  }, [showRecap]);


  // Spec §3.2: the Activity REPORTS its status to the shell rather than being
  // polled. The three expressions are the ones the code already used for "is a
  // meeting live": `busy` is the quit wait's condition (the shell invokes
  // `quit_app` only once it is false, and its `set_busy` registry is what
  // Rust's ⌘Q router and close rule read — §4.3, §4.4), extended by the drain
  // below because "relay disconnected" and "finished" are not the same moment;
  // `gatewayLocked` is the settings lock's; `label` is the header badge's text
  // — so the shell's
  // notion of busy is the pipeline's, not a new one. `stop` is what the shell
  // calls after the user confirms ⌘Q.
  //
  // `stop` reaches the shell through a ref so the effect keys on the STATUS and
  // not on the hook's function identity: the real `stop` is a stable
  // useCallback, but a re-created one (every test mock returns a fresh closure
  // per render) would re-report on each render, each report re-renders the
  // shell, and the shell re-renders this Activity — a loop.
  const stopRef = useRef(stop);
  useEffect(() => { stopRef.current = stop; }, [stop]);
  // The post-meeting DRAIN. The relay closing is not the meeting being
  // finished: after `disconnected` the SSE is still delivering the summary
  // (useSummarySave writes summary_<lang>.txt), then event_end fires the
  // meeting_end rollup, and useMeetingSync uploads the folder — +1.1 s and
  // +1.9 s in a clean trace. A quit at `disconnected` killed the process inside
  // that window and lost summary_da.txt, meeting_end and sync.json (seen
  // 2026-09-07, the first time the confirm actually quit). So `busy` also holds
  // while the rollup has not fired — event_end, or its 20 s fallback — or a
  // folder sync is in flight. Bounded: runFolderSync has no timeout, and a sync
  // that never settles must not trap the user behind a confirm that never
  // completes (the MEE-212 hang shape); after DRAIN_MAX_MS the drain releases
  // `busy` and the launch sweep is the net, as it is for any unsynced folder
  // (nothing local is lost — without a sync marker the sweep re-plans the whole
  // folder). 60 s is not ample: putWithRetry allows three attempts with 1 s and
  // 5 s sleeps per file, so a multi-MB mp3 on a slow uplink can outlast it.
  // Genuinely idle — nothing running, nothing draining — is unchanged: busy
  // false, quit at once. Two residues, both the sweep's to catch: Clear resets
  // startedAt, which ends the drain with a sync possibly still in flight (the
  // timer is keyed on meetingOver, so the sync cannot hold busy on its own
  // without losing the bound); and the recorder's final mp3 flush
  // (`recordEnabled` drops at `disconnected`) is outside this drain — on the
  // Stop path the drain always outlasts it, on an auto-end whose rollup and
  // sync finished before the relay closed it is as unguarded as before P4.
  const DRAIN_MAX_MS = 60_000;
  const [drainExpired, setDrainExpired] = useState(false);
  useEffect(() => {
    if (!meetingOver) { setDrainExpired(false); return; }
    const t = setTimeout(() => setDrainExpired(true), DRAIN_MAX_MS);
    return () => clearTimeout(t);
  }, [meetingOver]);
  // The removal job holds the wait on its own too: after a Clear `meetingOver` is false, and the job is bounded by its own timers.
  const draining = (meetingOver && !drainExpired && (!rollupDone || syncStatus === "syncing")) || voiceFilesPending;
  // The session word — the old header badge's text, now the shell's (sidebar
  // badge, session strip, quit prompt). The relay's own state
  // ("live", "reconnecting", "interrupted") is shown as-is; the two client-side
  // phases go through `t`.
  const statusLabel = isLiveOrFinalizing
    ? (captions.phase === "finalizing" ? t("capture.status.finalizing") : state)
    : starting ? t("capture.status.starting") : draining ? t("capture.status.finalizing") : undefined;
  // The copy for a control that calls `stop` NOW: "Cancel" while a start is in
  // flight (MEE-123 — it is not a running meeting yet), "Stop" once it is.
  // Undefined while the relay is down: the post-meeting drain keeps `busy`
  // true, but there is nothing left for the user to end, and a Stop button
  // over a meeting that has already stopped would be a lie.
  const stopLabel = state === "disconnected"
    ? undefined
    : starting ? t("capture.header.cancel") : t("capture.header.stop");
  const unsavedWords = addDraft.waiting === null ? undefined : t("capture.add.quit", { name: addDraft.waiting });
  const recording = !starting && (state === "live" || state === "reconnecting" || state === "interrupted") && captions.phase !== "finalizing" && captions.phase !== "ended";
  // The recording line: the time, the name and how each side's sound is doing.
  const sides = useSessionHealth({ t, recording, dual, legStatus, degradedLegs: captions.sttDegradedLegs, micMuted: micMute.muted });
  const recordingSince = recording && startedAt ? startedAt.getTime() : undefined;
  const shownName = details.name.trim() || undefined;
  useEffect(() => {
    const busy = state !== "disconnected" || draining;
    reportStatus({
      notice: recording ? t("capture.recordingNotice") : undefined,
      startedAt: recordingSince,
      name: busy ? shownName : undefined,
      health: sides.health,
      warning: sides.warning,
      busy,
      label: statusLabel,
      // `starting` = the relay is up but no genuine `live` yet (MEE-123): the
      // shell paints it amber, not the red of a running meeting.
      pending: starting,
      gatewayLocked: captionStreamOpen,
      stop: () => stopRef.current(),
      stopLabel,
      unsaved: unsavedWords,
    });
    // One line per transition into the session trace (no-op until it opens):
    // what the shell was told, and what held busy — the question the
    // 2026-09-07 14:18 trace could not answer. `syncStatus` and `rollupDone`
    // are deps so their transitions are lines too; a same-value re-report is
    // harmless to the shell (its set_busy keys on the busy SET).
    void traceRef.current?.log("status", {
      busy, label: statusLabel ?? null, gatewayLocked: captionStreamOpen, draining, rollupDone, syncStatus,
    });
  }, [reportStatus, state, draining, statusLabel, starting, stopLabel, captionStreamOpen, rollupDone, syncStatus, unsavedWords, recording, t, recordingSince, shownName, sides]);

  // Every identifier the View's JSX references, in the order it reads them.
  // Not memoised: one component, one render is what App did too (§3.2).
  const value: CaptureContextValue = {
    // header (the tabs) and the Hjem current-meeting card
    isLiveOrFinalizing, starting, view, setView,
    sheet: sheetState.sheet, setSheetOpen: sheetState.setSheetOpen, setSheetWidth: sheetState.setSheetWidth, stop, captions, state, stopLabel,
    // setup summary + box
    inSession, dualMode, setDualMode, yourLang, theirLang, myLanguages,
    translateTo, setTranslateTo, devices, deviceId, setDeviceId,
    serverUrl, token, ready, readyKnown, notReadyHintKey, arvidAccount: account, openSettings: openSetupSettings, meetingOver, onClearAll, onStart,
    // the live bar
    error, warning,
    accountBalance, buyPhotos: () => { void openAccountBilling(); }, noCreditsToStart: noCreditsToStart(error), notConnectedToStart: notConnectedToStart(error),
    startPayer: payerRefusedStart(error), onStartOwn: () => { armOwnCredits(); onStart(); }, ownCreditsNext,
    // work area
    details, patchDetails, prefillFromCalendar: calendar.prefillFromCalendar, startedAt, notes, setNotes, notesSave,
    visuals: visual.entries, addImage: visual.addImage, openCamera: camera.open,
    takeScreenshot: () => { void screenshot.take("main"); },
    screenshotNotice: screenshot.notice, openScreenSettings: screenshot.openSettings,
    shortcutRefusedKey: shortcut.refusedKey, shortcutKey: shortcut.registeredKey,
    panelHidden: panelHide.hidden, showPanel: panelHide.show, panelKey: panelHide.key, panelKeyRefused: panelHide.refusedKey,
    assistants: assistantLinks.assistants, assistantChosen: assistantLinks.chosen, openInAssistant: assistantLinks.open, openPluginPage: assistantLinks.openHelp,
    noteSheet: sheet,
    team,
    screenshotsRead: SCREENSHOTS_READ, openImages: () => { if (visual.entries.length > 0) setImagesViewOpen(true); },
    assists: allAssists, assistEnabled: assistEnabledLatched,
    // upload / from-a-link tabs
    uploadJobs, uploadSubmit, uploadAppendJob, addedFiles, addDraft,
    syncLibraryFolder: (folder: string) => { meeting.folderComplete(folder); syncLibraryFolder(folder); },
    // header sync state, and the Hjem last-meeting card
    syncStatus, folderName, transcriptPath, openFolder, durationSeconds, endedName,
  };
  return (
    <CaptureContext.Provider value={value}>
      {children}
      {/* The session's own dialogs — rendered by the Activity, not the View,
          so they are visible from every route (see the header comment). The
          shell's quit prompt renders after this whole tree, so it still stacks
          above them, as it did when the View rendered these. The viewfinder is
          FIRST: all three are `fixed inset-0 z-50`, so DOM order is the
          stacking order, and a countdown must land over an open viewfinder. */}
      <CameraModal camera={camera} />
      <ImagesView open={imagesViewOpen} entries={visual.entries} screenshotsRead={SCREENSHOTS_READ}
        readImage={visual.readImage} onClose={() => setImagesViewOpen(false)} />
      {showRecap && folderName && (
        <RecapModal
          name={endedName}
          durationSeconds={durationSeconds}
          summaries={captions.summaries}
          sourceLang={yourLang ?? ""}
          endReason={captions.endReason}
          transcriptSaved={transcriptPath !== null}
          creditsStop={stopAtLimit(accountBalance, captions.endReason, endedAt?.getTime() ?? Date.now())}
          assists={allAssists}
          onOpenFolder={openFolder}
          onCopySummary={copyText}
          // The meeting's own page, where everything about it is; the recap steps aside so it does not cover it.
          onOpenMeeting={recapHasPage ? () => { setRecapDismissed(true); navigate({ module: "meetings", params: { id: folderName } }); } : undefined}
          // Open is a way out of the recap as well: this dialog is rendered
          // by the Activity on EVERY route, so left standing it would cover
          // the Arvid Help page it just sent the user to.
          onOpenAssist={() => { setRecapDismissed(true); navigate({ module: "assist" }); }}
          onClose={() => setRecapDismissed(true)}
        />
      )}
      {autoEndWarning && (
        <CountdownModal
          reason={autoEndWarning.reason}
          secondsRemaining={autoEndWarning.secondsRemaining}
          onContinue={() => void continueEvent()}
          onDismiss={dismissAutoEndWarning}
        />
      )}
    </CaptureContext.Provider>
  );
}
