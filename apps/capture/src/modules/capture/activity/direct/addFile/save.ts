// Saves an added sound file as a meeting. Everything is built in `<root>/adding/<folder>/` and one rename puts the folder
// into `events/`, so a meeting is whole or not there. The sound is copied in parts and never read whole.
import { eventFolderName, formatNoteLine } from "@arvid/core/lib/transcript";
import { metadataToJson, type MeetingMetadata, type MeetingVisual } from "@/lib/meeting-metadata";
import { stampOf, type StampSource } from "@/lib/meetingStamp";
import { photoFileName, serializeVisuals, type VisualEntry } from "@/modules/capture/lib/visualContext";
import { CAPTURE_ROOT, EVENTS_DIR, RECORDED_BY } from "@/modules/capture/storage";
import type { Docs } from "./docs";

const PART = 4 * 1024 * 1024;
const MOVE_TRIES = 5;
const MOVE_WAIT_MS = 200;
const NAME_CHARS = 80;
const ADDING_DIR = `${CAPTURE_ROOT}/adding`;

export interface AddedPhoto {
  bytes: Uint8Array;
  mime: string;
  source: "file" | "paste";
  takenAt: Date | null;
}

export interface AddedMeetingInput {
  sound: Pick<File, "name" | "size" | "slice">;
  name: string;
  startedAt: Date;
  seconds: number | null;
  participants: string;
  topic: string;
  references: string;
  language: string;
  /** One text, saved as one note. */
  notes: string;
  photos: AddedPhoto[];
  onCopied?: (bytes: number) => void;
}

export interface SaveDeps {
  docs: Docs;
  stamp: () => Promise<StampSource>;
  appVersion: string;
}

export type SaveResult = { ok: true; folder: string } | { ok: false; why: "sound_unreadable" | "not_saved" };

class SoundUnreadable extends Error {}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The name without its ending, and the ending in small letters. */
function splitName(name: string): { stem: string; ext: string } {
  const at = name.lastIndexOf(".");
  return at > 0 ? { stem: name.slice(0, at), ext: name.slice(at + 1).toLowerCase() } : { stem: name, ext: "" };
}

/** The time a photo carries: when it was taken, or when the meeting started. */
const stampFor = (photo: AddedPhoto, startedAt: Date): Date => photo.takenAt ?? startedAt;

/** Today's folder name, with -2, -3… on the name part until no meeting has it. */
function freeFolder(name: string, startedAt: Date, taken: ReadonlySet<string>): string {
  const whole = eventFolderName(name.slice(0, NAME_CHARS), startedAt);
  const at = whole.indexOf("_");
  for (let n = 1; ; n += 1) {
    const folder = n === 1 ? whole : `${whole.slice(0, at)}-${n}${whole.slice(at)}`;
    if (!taken.has(folder)) return folder;
  }
}

async function copySound(docs: Docs, to: string, sound: AddedMeetingInput["sound"], onCopied?: (bytes: number) => void): Promise<void> {
  for (let at = 0; at < sound.size; at += PART) {
    const end = Math.min(at + PART, sound.size);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await sound.slice(at, end).arrayBuffer());
    } catch {
      throw new SoundUnreadable();
    }
    if (bytes.length !== end - at) throw new SoundUnreadable();
    await docs.writePart(to, bytes, at === 0);
    onCopied?.(end);
  }
}

async function build(input: AddedMeetingInput, { docs, stamp, appVersion }: SaveDeps, dir: string): Promise<void> {
  const { stem, ext } = splitName(input.sound.name);
  const start = input.startedAt;
  const name = input.name.trim() || stem;
  await docs.mkdir(dir);
  await copySound(docs, `${dir}/audio_source${ext ? `.${ext}` : ""}`, input.sound, input.onCopied);

  const entries: VisualEntry[] = [];
  for (const [i, photo] of input.photos.entries()) {
    const file = photoFileName(i + 1, photo.mime === "image/png" ? "png" : "jpg");
    await docs.writePart(`${dir}/${file}`, photo.bytes, true);
    entries.push({ id: file, file, takenAt: stampFor(photo, start), source: photo.source, status: "pending" });
  }
  if (entries.length > 0) await docs.writeText(`${dir}/visual.txt`, serializeVisuals(entries));
  if (input.notes.trim()) await docs.writeText(`${dir}/notes.txt`, formatNoteLine(input.notes, start));

  const meta: MeetingMetadata = {
    name, participants: input.participants, topic: input.topic, references: input.references,
    startedAt: start.toISOString(), appVersion, source: "file-upload", addedAt: new Date().toISOString(),
    languages: [input.language], soundFile: input.sound.name,
    visuals: entries.map((e): MeetingVisual => ({ file: e.file, takenAt: e.takenAt.toISOString(), source: e.source as MeetingVisual["source"], status: "pending" })),
    recordedBy: RECORDED_BY,
    ...stampOf(await stamp(), appVersion, { made: false }),
  };
  if (input.seconds !== null) {
    const seconds = Math.round(input.seconds);
    meta.durationSeconds = seconds;
    meta.endedAt = new Date(start.getTime() + seconds * 1000).toISOString();
  }
  await docs.writeText(`${dir}/meeting.json`, metadataToJson(meta));
}

/** Saves the meeting; never rejects. Whatever fails, nothing is left under `events/` or `adding/`. */
export async function saveAddedMeeting(input: AddedMeetingInput, deps: SaveDeps): Promise<SaveResult> {
  const { docs } = deps;
  let dir: string | null = null;
  try {
    await docs.mkdir(EVENTS_DIR);
    const taken = new Set(await docs.names(EVENTS_DIR));
    const folder = freeFolder(input.name.trim() || splitName(input.sound.name).stem, input.startedAt, taken);
    dir = `${ADDING_DIR}/${folder}`;
    await build(input, deps, dir);
    for (let attempt = 1; ; attempt += 1) {
      try {
        await docs.rename(dir, `${EVENTS_DIR}/${folder}`);
        return { ok: true, folder };
      } catch (e) {
        if (attempt === MOVE_TRIES) throw e;
        await wait(MOVE_WAIT_MS);
      }
    }
  } catch (e) {
    if (dir) await docs.remove(dir).catch(() => {});
    return { ok: false, why: e instanceof SoundUnreadable ? "sound_unreadable" : "not_saved" };
  }
}

/** Removes every folder an earlier run left half copied in `adding/`. */
export async function cleanAdding(docs: Docs): Promise<void> {
  let left: string[];
  try {
    left = await docs.names(ADDING_DIR);
  } catch {
    return;
  }
  for (const name of left) await docs.remove(`${ADDING_DIR}/${name}`).catch(() => {});
}
