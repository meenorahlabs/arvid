// A file the platform has finished: its text and summary are fetched and written, transcript.txt last (its being
// there means "finished"), and only then is the platform told that the app has them.
import { formatNoteLine } from "@arvid/core/lib/transcript";
import { metadataToHeader, type MeetingMetadata } from "@/lib/meeting-metadata";
import { collapseDescription } from "@/modules/capture/lib/visualContext";
import { dirOf, patchMark, readMeeting, updateMeeting, writeWhole, type Mark } from "./details";
import { stopped, type Outcome } from "./states";
import { sleep, type Deps, type Reply, type Wire } from "./wire";

const TRIES = 5;
const GAP_MS = 2000;

export interface Finish { deps: Deps; wire: Wire; folder: string; trace: (at: string, extra?: Record<string, unknown>) => void }

/** A call tried up to 5 times, 2 s apart; the answer when it is a 200 or a 404, else null. */
async function body(call: () => Promise<Reply | null>): Promise<Reply | null> {
  for (let i = 0; i < TRIES; i += 1) {
    if (i > 0) await sleep(GAP_MS);
    const r = await call();
    if (r !== null && (r.status === 200 || r.status === 404)) return r;
  }
  return null;
}

interface Row { text: string; start: number; end: number | null }

/** The usable lines: a text that is not blank and a whole `start_ms` of 0 or more. */
function rowsOf(text: string): Row[] {
  const rows: Row[] = [];
  for (const line of text.split("\n")) {
    let row: unknown;
    try { row = JSON.parse(line); } catch { continue; }
    if (typeof row !== "object" || row === null) continue;
    const { text: said, start_ms: start, end_ms: end } = row as Record<string, unknown>;
    if (typeof said !== "string" || collapseDescription(said) === "") continue;
    if (typeof start !== "number" || !Number.isInteger(start) || start < 0) continue;
    rows.push({ text: collapseDescription(said), start, end: typeof end === "number" && Number.isFinite(end) && end >= 0 ? end : null });
  }
  return rows;
}

/** Tells the platform the app has the text: at most 5 times; any answer but "not ended yet" or a 5xx ends it. True when it answered. */
async function saySaved(f: Finish, id: string): Promise<boolean> {
  for (let i = 0; i < TRIES; i += 1) {
    if (i > 0) await sleep(GAP_MS);
    const r = await f.wire.saved(id);
    if (r !== null && r.status !== 409 && r.status < 500) return true;
  }
  return false;
}

export async function finishFile(f: Finish, mark: Mark): Promise<Outcome> {
  const { deps, folder } = f;
  const text = await body(() => f.wire.text(mark.eventId));
  if (text === null) return stopped("unreachable", deps.online());
  const rows = text.status === 200 ? rowsOf(text.text) : [];
  if (rows.length === 0) return stopped("unsure", deps.online());
  const summary = await body(() => f.wire.summary(mark.eventId, mark.lang));
  if (summary === null) return stopped("unreachable", deps.online());
  const summaryText = summary.status === 200 && summary.text.trim() !== "" ? summary.text : null;

  const dir = dirOf(folder);
  if (summaryText !== null) await writeWhole(deps.docs, `${dir}/summary_${mark.lang}.txt`, summaryText);
  const last = rows[rows.length - 1].end;
  await updateMeeting(deps.docs, folder, (m) => {
    const by = { service: "arvid-platform", profile: mark.profile };
    const visuals = Array.isArray(m.visuals) ? (m.visuals as Array<{ status?: string }>) : [];
    m.madeWith = { transcript: by, ...(summaryText !== null ? { summary: by } : {}), ...(visuals.some((v) => v.status === "described") ? { pictures: by } : {}) };
    const start = typeof m.startedAt === "string" ? new Date(m.startedAt) : null;
    if (typeof m.durationSeconds !== "number" && last !== null && start && !Number.isNaN(start.getTime())) {
      const seconds = Math.ceil(last / 1000);
      m.durationSeconds = seconds;
      m.endedAt = new Date(start.getTime() + seconds * 1000).toISOString();
    }
  });
  const meeting = await readMeeting(deps.docs, folder);
  const start = new Date(String(meeting.startedAt));
  const head = metadataToHeader(meeting as MeetingMetadata);
  const lines = rows.map((r) => formatNoteLine(r.text, new Date(start.getTime() + r.start))).join("");
  await writeWhole(deps.docs, `${dir}/transcript.txt`, head + lines);

  const told = await saySaved(f, mark.eventId);
  f.trace("saved", { told });
  if (told) await patchMark(deps.docs, folder, { savedAt: new Date().toISOString() }).catch(() => {});
  return { at: "done", summary: summaryText !== null };
}
