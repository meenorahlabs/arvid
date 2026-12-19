// The Meetings module's calls about who sees a meeting: the page's line and action (Rust decides both), Make private
// (Rust makes the file Private first, then takes the meeting back) and Share with the team (Rust writes Team, then that
// one folder is sent). Both changes run in the meeting's turn (lib/meetingFile), refuse a running meeting before any
// call, and are remembered so a later write of an older body keeps them. `invoke` and the folder sender are handed in
// (lib/tauriSharing.ts). `subscribePassEnded`, when given, tells the page that a storage pass ended so it asks again.
// No id is logged.
import { inTurn, isHeld, setVisibility } from "@/lib/meetingFile";

export type PageLineWord = "shared" | "notYet" | "private" | "cannotShare" | "elsewhere" | "waiting";
export type PageAction = "makePrivate" | "share";
export interface PageLine { line: PageLineWord | null; action: PageAction | null }
export type TakeBackAnswer = "done" | "waiting" | "elsewhere" | "shared" | "running" | "failed";
export type ShareAnswer = "done" | "running" | "failed";

export interface Sharing {
  line(id: string): Promise<PageLine>;
  makePrivate(id: string): Promise<TakeBackAnswer>;
  share(id: string): Promise<ShareAnswer>;
  /** Calls the handler each time a storage pass ends; returns the unsubscribe. Absent where nothing reports passes. */
  subscribePassEnded?: (handler: () => void) => () => void;
}

export interface SharingDeps {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  syncFolder: (id: string) => void;
  subscribePassEnded?: (handler: () => void) => () => void;
}

const LINES: readonly string[] = ["shared", "notYet", "private", "cannotShare", "elsewhere", "waiting"];
const ACTIONS: readonly string[] = ["makePrivate", "share"];
const TAKE_BACK: readonly string[] = ["done", "waiting", "elsewhere", "shared"];
const NONE: PageLine = { line: null, action: null };

function readLine(a: unknown): PageLine {
  if (typeof a !== "object" || a === null) return NONE;
  const { line, action } = a as { line?: unknown; action?: unknown };
  if (typeof line !== "string" || !LINES.includes(line)) return NONE;
  return { line: line as PageLineWord, action: typeof action === "string" && ACTIONS.includes(action) ? (action as PageAction) : null };
}

export function createSharing({ invoke, syncFolder, subscribePassEnded }: SharingDeps): Sharing {
  return {
    line: async (id) => {
      try {
        return readLine(await invoke("team_meeting_get", { id }));
      } catch {
        return NONE;
      }
    },
    makePrivate: (id) =>
      inTurn<TakeBackAnswer>(id, async () => {
        if (isHeld(id)) return "running";
        let answer: unknown;
        try {
          answer = await invoke("team_take_back", { id });
        } catch {
          return "failed";
        }
        if (typeof answer !== "string" || !TAKE_BACK.includes(answer)) return "failed";
        if (answer !== "shared") setVisibility(id, "private");
        if (answer === "done") void Promise.resolve(invoke("team_fetch", { why: "take_back" })).catch(() => {});
        return answer as TakeBackAnswer;
      }),
    share: (id) =>
      inTurn<ShareAnswer>(id, async () => {
        if (isHeld(id)) return "running";
        try {
          await invoke("meeting_visibility_set", { id, visibility: "team" });
        } catch {
          return "failed";
        }
        setVisibility(id, "team");
        syncFolder(id);
        return "done";
      }),
    subscribePassEnded,
  };
}
