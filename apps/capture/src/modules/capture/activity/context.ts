// The Activity's context (spec §2.5 `activity/context.ts`): today's in-scope
// values the View reads — App.tsx's locals, typed from the hooks that produce
// them so nothing here can drift from the engine. One context for v1 (§3.2):
// every consumer re-renders on every caption, which is what App did as one
// component. Splitting it (SessionMeta vs Captions) is a later, module-internal
// lever; the shell contract does not change.
//
// Lives under activity/ because rule 4 (§2.4) allows `@arvid/core/hooks/*`
// imports only there — these are type-only, but the boundary scan is on the
// specifier, and the View must stay hook-free either way.
import { createContext, type Dispatch, type SetStateAction } from "react";
import type { useRelayConnection } from "@arvid/core/hooks/useRelayConnection";
import type { useCaptions } from "@arvid/core/hooks/useCaptions";
import type { NoteEntry, NotesSave } from "@arvid/core/hooks/useNotesSave";
import type { MessageKey } from "@/shell/services";
import type { CalendarEventRecord, Visibility } from "@/lib/meeting-metadata";
import type { MeetingSync, SyncStatus } from "./syncSeam";
import type { ScreenshotNotice } from "@/modules/capture/lib/screenshot";
import type { AssistFrame } from "@/modules/capture/lib/assistFrame";
import type { UseUploadJobs } from "@/modules/capture/hooks/useUploadJobs";
import type { VisualContext } from "@/modules/capture/hooks/useVisualContext";
import type { MeetingDetailsValue } from "@/modules/capture/views/notes";
import type { BalanceFigures } from "@/modules/capture/views/balance";
import type { AddedFiles } from "@/modules/capture/lib/addedTypes";
import type { AddDraft } from "@/modules/capture/hooks/useAddDraft";
import type { MyLanguagesApi } from "@/modules/capture/hooks/useMyLanguages";
import type { AssistantKey } from "@/lib/assistantLink";
import type { SheetEntry } from "@/modules/capture/lib/noteSheet";
import type { SheetState } from "@/modules/capture/hooks/useSheetState";

// The engine types a View's props name. Re-exported from here — the one file
// under views/ may not be — so a section's `import type` never spells a hook
// path (rule 4 is a specifier scan; `import type` looks the same to it).
export type { Captions, Summary } from "@arvid/core/hooks/useCaptions";
export type { NoteEntry } from "@arvid/core/hooks/useNotesSave";

type Relay = ReturnType<typeof useRelayConnection>;
type Captions = ReturnType<typeof useCaptions>;
type Setter<T> = Dispatch<SetStateAction<T>>;

/** Every identifier the View's JSX — CaptureView and the Hjem cards — references,
 *  grouped by where it reads them. The recap and countdown modals are NOT here:
 *  they are rendered by the Activity itself (CaptureSession.tsx), so a meeting
 *  that ends while the user is on Hjem still raises a visible dialog (MEE-219). */
export interface CaptureContextValue {
  /** Who sees the meeting: the line beside Start (`shown`, `pick`) and the running meeting's line (`during`, `change`);
   *  a value of null means no line (team meetings are not connected). */
  team: { shown: Visibility | null; pick: (v: Visibility) => void; during: Visibility | null; change: (v: Visibility) => void };
  // header (the tabs) and the Hjem current-meeting card
  isLiveOrFinalizing: boolean;
  starting: boolean;
  view: "live" | "upload" | "link";
  setView: Setter<"live" | "upload" | "link">;
  /** The transcript sheet: open, closed or as the Settings choice, and the width dragged in this meeting. Held here so Home and back keeps it. */
  sheet: SheetState;
  setSheetOpen: (open: boolean) => void;
  setSheetWidth: (width: number | null) => void;
  stop: Relay["stop"];
  captions: Captions;
  state: Relay["state"];
  /** The copy for a control that calls `stop` now — "Cancel" while starting,
   *  "Stop" once live; undefined when there is nothing the user can end. */
  stopLabel: string | undefined;
  /** MEE-275: fill EMPTY meeting details from the linked calendar event (idle only); answers the event, or null. */
  prefillFromCalendar: () => Promise<CalendarEventRecord | null>;
  // setup summary + box
  inSession: boolean;
  dualMode: boolean;
  setDualMode: Setter<boolean>;
  /** What the person speaks and what the other side spoke last; `null` until chosen. */
  yourLang: string | null;
  theirLang: string | null;
  /** The person's own languages: their buttons, what the service takes, and the one place a press is made. */
  myLanguages: MyLanguagesApi;
  translateTo: string | null;
  setTranslateTo: Setter<string | null>;
  devices: MediaDeviceInfo[];
  deviceId: string;
  setDeviceId: Setter<string>;
  serverUrl: string;
  token: string;
  /** Whether a meeting can start (the seam's answer) and the copy that says why not. */
  ready: boolean;
  /** Whether `ready` is an answer yet (the open build asks Rust at launch and after each sign-in event). */
  readyKnown: boolean;
  notReadyHintKey: MessageKey;
  /** The meeting goes to an Arvid account; Translate and Upload are hidden. */
  arvidAccount: boolean;
  openSettings: () => void;
  meetingOver: boolean;
  onClearAll: () => void;
  onStart: () => void;
  // the live bar
  error: Relay["error"];
  warning: Relay["warning"];
  /** An Arvid account meeting's minutes and photos left; null when there are none to show. */
  accountBalance: BalanceFigures | null;
  /** Opens the account's Billing page (the "Buy more photos" button). */
  buyPhotos: () => void;
  /** The error line is a Start refused for no credits: the View puts "Top up" beside it. */
  noCreditsToStart: boolean;
  /** The error line is a Start refused because this computer is not (`not`) or no longer (`noLonger`) connected to the
   *  Arvid account: the View shows a Connect button with it. Null for every other line. */
  notConnectedToStart: "not" | "noLonger" | null;
  /** The error line is a Start refused because another account's credits can't be used: that name, else null. */
  startPayer: string | null;
  /** "Use my own credits for this meeting": starts at once with the person's own credits. */
  onStartOwn: () => void;
  /** The next Start will use the person's own credits (the flag is held). */
  ownCreditsNext: boolean;
  // work area
  details: MeetingDetailsValue;
  patchDetails: (patch: Partial<MeetingDetailsValue>) => void;
  startedAt: Date | null;
  notes: NoteEntry[];
  setNotes: Setter<NoteEntry[]>;
  notesSave: NotesSave;
  // visual context (MEE-214): the photos added to the running meeting
  visuals: VisualContext["entries"];
  addImage: VisualContext["addImage"];
  /** Opens the viewfinder the ACTIVITY renders (MEE-226) — the strip's camera
   *  button, the same sheet the panel's button raises. A no-op once the
   *  meeting is over; the sheet is never the View's, so it survives Hjem. */
  openCamera: () => void;
  /** One screenshot of an area of the screen, from the strip's button. */
  takeScreenshot: () => void;
  /** The line the last screenshot press ended in, if it was told. */
  screenshotNotice: ScreenshotNotice | null;
  /** Opens the system's Screen Recording settings. */
  openScreenSettings: () => void;
  /** The screenshot shortcut's label when the system refused it, for the image row's line. */
  shortcutRefusedKey: string | null;
  /** The screenshot shortcut's label while it is registered, for the button's title. */
  shortcutKey: string | null;
  /** The meeting panel was hidden by the person (its Hide button or the panel key) and is still hidden. */
  panelHidden: boolean;
  /** Puts the panel back on screen without activating Arvid. */
  showPanel: () => void;
  /** The panel key's label while the system holds it, for the line that says the panel is hidden. */
  panelKey: string | null;
  /** The panel key's label when the system refused it, for a line naming it. */
  panelKeyRefused: string | null;
  /** The assistant apps main offers for the running meeting, in the order shown; empty when none is offered. */
  assistants: AssistantKey[];
  /** The assistant main remembers as the person's choice, only while it is offered; null when none. */
  assistantChosen: AssistantKey | null;
  /** Opens one of those assistants with the meeting's first message. */
  openInAssistant: (app: AssistantKey) => void;
  /** Opens the plugin's page, for "How to add it". */
  openPluginPage: () => void;
  /** The entries of every writer for the notes sheet, built once per read; null before go-live, after Clear, when the read answered off and until the meeting's first read answers. */
  noteSheet: SheetEntry[] | null;
  /** This build's meeting server reads a screenshot: a waiting one says "reading…". */
  screenshotsRead: boolean;
  /** Opens the larger view of every image, which the Activity renders. */
  openImages: () => void;
  // Arvid Help (MEE-236): the meeting's asks — the server's frames merged with
  // the local pseudo-frames for asks it never accepted — and whether it is on.
  assists: AssistFrame[];
  assistEnabled: boolean;
  // upload / from-a-link tabs
  uploadJobs: UseUploadJobs["jobs"];
  uploadSubmit: UseUploadJobs["submit"];
  uploadAppendJob: UseUploadJobs["appendJob"];
  syncLibraryFolder: MeetingSync["syncLibraryFolder"];
  // sync state + Open folder (header)
  syncStatus: SyncStatus;
  folderName: string | null;
  transcriptPath: string | null;
  openFolder: () => Promise<void>;
  /** Added sound files written on an Arvid account; null where the build has none. */
  addedFiles: AddedFiles | null;
  /** The Add page's draft, held here so no screen change loses it. */
  addDraft: AddDraft;
  /** The recap's own number — `startedAt` to the `event_end` that set
   *  `endedAt` — read by the Hjem last-meeting card too; 0 until event_end lands. */
  durationSeconds: number;
  /** The name the meeting had when it ended ("" for none): the title is emptied the instant a meeting is over
   *  (MEE-38), so the recap and the last-meeting card read it from here. Cleared by the next Start and by New meeting. */
  endedName: string;
}

export const CaptureContext = createContext<CaptureContextValue | null>(null);
