// The Meetings module's two calls to rename a meeting: read the file's own name and set it. Both run in the meeting's
// turn (lib/meetingFile) and refuse a meeting that is still running, before any call. Rust answers with one word; an
// answer the module does not know is "failed". `invoke` is handed in (lib/tauriName.ts); no id, name or path is logged.
import { inTurn, isHeld, setRenamed } from "@/lib/meetingFile";

export type Reason = "running" | "no_details" | "damaged" | "newer" | "bad_name" | "failed";
export type RenameAnswer = { ok: true } | { ok: false; reason: Reason };
export type OwnNameAnswer = { ok: true; name: string | null } | { ok: false; reason: Reason };

export interface Renamer {
  ownName(id: string): Promise<OwnNameAnswer>;
  rename(id: string, name: string): Promise<RenameAnswer>;
}

export interface RenameDeps {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

const WORDS: readonly string[] = ["no_details", "damaged", "newer", "bad_name", "failed"];
const reasonOf = (e: unknown): Reason => (typeof e === "string" && WORDS.includes(e) ? (e as Reason) : "failed");

export function createRenamer({ invoke }: RenameDeps): Renamer {
  return {
    ownName: (id) =>
      inTurn<OwnNameAnswer>(id, async () => {
        if (isHeld(id)) return { ok: false, reason: "running" };
        try {
          const name = await invoke("meeting_name_get", { id });
          return { ok: true, name: typeof name === "string" ? name : null };
        } catch (e) {
          return { ok: false, reason: reasonOf(e) };
        }
      }),
    rename: (id, name) =>
      inTurn<RenameAnswer>(id, async () => {
        if (isHeld(id)) return { ok: false, reason: "running" };
        try {
          await invoke("meeting_name_set", { id, name });
        } catch (e) {
          return { ok: false, reason: reasonOf(e) };
        }
        setRenamed(id, name.trim());
        return { ok: true };
      }),
  };
}
