// The photos of an added file, described one after the other beside the sound. Each photo is counted as sent in the
// mark before it is sent, and once, whatever comes back; one that fails, is cut off or was sent by an earlier run is
// written without a description. A photo never stops the sound. The describer has a latch of its own, so a live
// meeting's is neither read nor set.
import { inTurn } from "@/lib/meetingFile";
import { makeDescribeImage } from "@/modules/capture/lib/visionApi";
import { formatVisualLine, photoLimitOf, type VisualEntry } from "@/modules/capture/lib/visualContext";
import { dirOf, patchMark, readMeeting, readText, updateMeeting, writeWhole } from "./details";
import { MAX_DESCRIBED_PHOTOS } from "@/modules/capture/lib/addedInput";
import { limited, PHOTO_LIMIT_MS, within, type Account, type Deps, type Wire } from "./wire";

/** A moment after which the photos that are left are not sent. */
export interface Cut { done: () => boolean; halt: () => void; halted: () => boolean; at: (ms: number) => void; stop: () => void; promise: Promise<"cut"> }

export function makeCut(): Cut {
  let fire: () => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  let stopped = false;
  const promise = new Promise<"cut">((resolve) => { fire = () => { over = true; resolve("cut"); }; });
  return {
    promise, done: () => over, halted: () => stopped, halt: () => { stopped = true; clearTimeout(timer); fire(); },
    at: (ms) => { clearTimeout(timer); timer = setTimeout(fire, Math.max(0, ms - Date.now())); },
    stop: () => clearTimeout(timer),
  };
}

interface Visual { file: string; takenAt: string; source: string; status: string }

export const visualsOf = (meeting: Record<string, unknown>): Visual[] => (Array.isArray(meeting.visuals) ? (meeting.visuals as Visual[]) : []);

const mimeOf = (file: string) => (file.endsWith(".png") ? "image/png" : "image/jpeg");

/** Writes one photo's outcome: its `status` in meeting.json and its line in visual.txt. */
async function settle(deps: Deps, folder: string, index: number, entry: Omit<VisualEntry, "id" | "file" | "takenAt" | "source">): Promise<void> {
  let line = "";
  let file = "";
  await updateMeeting(deps.docs, folder, (meeting) => {
    const v = visualsOf(meeting)[index] as unknown as Record<string, unknown>;
    v.status = entry.status;
    if (entry.failure) v.failure = entry.failure; else delete v.failure;
    file = String(v.file);
    line = formatVisualLine({ ...entry, id: String(v.file), file: String(v.file), takenAt: new Date(String(v.takenAt)), source: v.source as VisualEntry["source"] });
  });
  await inTurn(folder, async () => {
    const path = `${dirOf(folder)}/visual.txt`;
    const lines = (await readText(deps.docs, folder, "visual.txt"))?.split("\n").filter((l) => l !== "") ?? [];
    const at = lines.findIndex((l) => l.includes(`] ${file}: `));
    if (at === -1) lines.push(line.trimEnd()); else lines[at] = line.trimEnd();
    await writeWhole(deps.docs, path, lines.join("\n") + "\n");
  });
}

/** The photos an event takes: the first `MAX_DESCRIBED_PHOTOS` still pending from index `from` on. `count` goes into the
 *  create, and `end` is the index from which photos are written without a description. */
export function described(visuals: Array<{ status: string }>, from: number): { count: number; end: number } {
  const pending = visuals.flatMap((v, i) => (v.status === "pending" && i >= from ? [i] : []));
  return { count: Math.min(pending.length, MAX_DESCRIBED_PHOTOS), end: pending.length > MAX_DESCRIBED_PHOTOS ? pending[MAX_DESCRIBED_PHOTOS - 1] + 1 : visuals.length };
}

export interface PhotoRun {
  deps: Deps; wire: Wire; account: Account; folder: string; eventId: string;
  lang: string; name: string; topic: string;
  /** How many photos earlier runs had sent: the first that many are not sent again. */
  sentBefore: number;
  /** From this index on no photo is described (the event's limit). */
  end: number;
  cut: Cut;
  /** Called after each photo has an outcome. */
  onOne: () => void;
}

/** Describes every photo that is still pending. Rejects only when the folder can't be written. */
export async function describePhotos(r: PhotoRun): Promise<void> {
  const { deps, folder } = r;
  const latch: { status: number | null } = { status: null };
  const describe = makeDescribeImage({
    baseUrl: r.account.server, token: r.account.key, path: r.wire.describePath(r.eventId), lang: r.lang,
    context: () => ({ history: [], name: r.name, topic: r.topic }),
    fetchImpl: limited(deps.fetch, PHOTO_LIMIT_MS), encode: deps.encode, latch,
  });
  const visuals = visualsOf(await readMeeting(deps.docs, folder));
  for (const [i, v] of visuals.entries()) {
    if (r.cut.halted()) return;
    if (v.status !== "pending") continue;
    const without = { status: "failed" as const, failure: "failed" as const };
    if (i < r.sentBefore || i >= r.end || r.cut.done()) { await settle(deps, folder, i, without); r.onOne(); continue; }
    try {
      await patchMark(deps.docs, folder, { photosSent: i + 1 });
    } catch {
      await settle(deps, folder, i, without); r.onOne(); continue;
    }
    let entry: Parameters<typeof settle>[3] = without;
    try {
      const bytes = await deps.docs.read(`${dirOf(folder)}/${v.file}`);
      const work = describe({ bytes, mime: mimeOf(v.file), takenAt: new Date(v.takenAt) });
      const got = await Promise.race([within(PHOTO_LIMIT_MS, work), r.cut.promise.then(() => null)]);
      if (got) entry = { status: "described", text: got.text };
    } catch (e) {
      const photoLimit = photoLimitOf(e);
      entry = photoLimit ? { ...without, photoLimit } : without;
    }
    if (r.cut.halted()) return;
    await settle(deps, folder, i, entry);
    r.onOne();
  }
}
