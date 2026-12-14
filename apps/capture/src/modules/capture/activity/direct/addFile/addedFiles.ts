// The module the page calls for added sound files: the offer, saving a file as a meeting, and the line of files being
// written on the Arvid account. One file is written at a time in the order added, and the line is in memory only.
import { saveAddedMeeting, cleanAdding } from "./save";
import type { AddedState, AddedWhy } from "@/shell/contract";
import type { AddedFiles, AddInput } from "@/modules/capture/lib/addedTypes";
import { readText, dirOf } from "./details";
import { createOffer } from "./offer";
import { runFile } from "./run";
import { within, type Deps } from "./wire";

const CLEAR_LIMIT_MS = 60_000;
const NONE_YET: AddedState = { at: "stopped", why: "none_yet" as AddedWhy, again: true };

interface Entry { folder: string; name: string; state: AddedState }
interface Job { folder: string; ownCredits?: boolean }

export function createAddedFiles(deps: Deps): AddedFiles {
  const offer = createOffer(deps);
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const queue: Job[] = [];
  let listed: readonly Entry[] = [];
  let busy = false;
  let saving: Promise<unknown> = Promise.resolve();
  // What an earlier Arvid left half copied goes before any save starts; Add waits for that alone.
  const cleaned = cleanAdding(deps.docs).catch(() => {});
  // The copies of finished files go too, waited for at most 60 s and never failing: a run waits for this, Add does not.
  const clearing = async () => {
    try { await within(CLEAR_LIMIT_MS, Promise.resolve().then(() => deps.clearSounds())); } catch { /* the next start tries again */ }
  };
  const started = cleaned.then(clearing);

  const emit = () => {
    listed = [...entries.values()].map((e) => ({ ...e }));
    for (const l of [...listeners]) { try { l(); } catch { /* a listener never stops the rest */ } }
  };
  const set = (folder: string, state: AddedState, name?: string) => {
    const e = entries.get(folder);
    entries.set(folder, { folder, name: name ?? e?.name ?? "", state });
    emit();
  };

  async function pump(): Promise<void> {
    if (busy) return;
    busy = true;
    await started;
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { folder } = job;
      const end = await runFile(deps, folder, {
        ownCredits: job.ownCredits,
        show: (state) => set(folder, state),
        named: (name) => set(folder, entries.get(folder)?.state ?? { at: "waiting" }, name),
      });
      if (end.at === "done") { await clearing(); try { deps.changed(folder, true); } catch { /* the page is told by the state */ } }
      set(folder, end);
    }
    busy = false;
  }

  const enqueue = (job: Job) => { set(job.folder, { at: "waiting" }); queue.push(job); void pump(); };

  async function meetingOf(folder: string): Promise<Record<string, unknown> | null> {
    try {
      const m: unknown = JSON.parse((await readText(deps.docs, folder, "meeting.json")) ?? "null");
      return typeof m === "object" && m !== null ? (m as Record<string, unknown>) : null;
    } catch { return null; }
  }
  const soundName = async (folder: string) => (await deps.docs.names(dirOf(folder)).catch(() => [] as string[])).find((n) => /^audio_source\.[A-Za-z0-9]+$/.test(n));

  return {
    known: offer.known,
    offer: offer.offer,
    async add(input: AddInput) {
      const result = saving.then(async () => {
        await cleaned;
        return saveAddedMeeting(input, { docs: deps.docs, stamp: deps.stamp, appVersion: deps.appVersion() });
      });
      saving = result;
      const saved = await result;
      if (!saved.ok) return saved;
      set(saved.folder, { at: "waiting" }, input.name.trim() || saved.folder);
      try { deps.changed(saved.folder, false); } catch { /* the file is saved; the answer stays good */ }
      queue.push({ folder: saved.folder });
      void pump();
      return saved;
    },
    state: (folder) => entries.get(folder)?.state ?? null,
    async look(folder) {
      const own = entries.get(folder)?.state;
      if (own) return own;
      const m = await meetingOf(folder);
      if (m?.source !== "file-upload" || !(await soundName(folder))) return null;
      try { return (await readText(deps.docs, folder, "transcript.txt")) === null ? NONE_YET : null; } catch { return null; }
    },
    list: () => listed,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    tryAgain(folder, opts) {
      const at = entries.get(folder)?.state.at;
      if (at === "waiting" || at === "working" || at === "done") return;
      enqueue({ folder, ownCredits: opts?.ownCredits === true });
    },
    async sound(folder) {
      const m = await meetingOf(folder);
      return m?.source === "file-upload" && typeof m.soundFile === "string" && m.soundFile !== "" ? m.soundFile : null;
    },
    recording: () => deps.recording(),
    recordingChanged: emit,
  };
}
