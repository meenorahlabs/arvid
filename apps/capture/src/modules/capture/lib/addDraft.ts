// The draft of the Add page as data, and every rule about it as a pure step: a new sound file, a refused one, Discard and
// Undo, what is typed. The hook holds one draft and applies these; nothing here reads a file or the window.
import type { SoundDate } from "./addedDates";
import { price, type Offer } from "./addedInput";
import type { AddInput } from "./addedTypes";

export interface DraftSound {
  file: File;
  seconds: number | null;
  /** Where the page plays it from. */
  url: string;
  date: Date;
  how: SoundDate["how"];
}

/** A photo on the page. `id` rises with every photo taken in, so it is also the order they were added in. */
export interface DraftPhoto {
  id: number;
  /** Name, size and time of the file; null for a pasted one, which is always new. */
  key: string | null;
  /** What the person sees: the file's name, or "Pasted photo". */
  name: string;
  bytes: Uint8Array;
  mime: string;
  /** The small picture, made from `bytes`. */
  url: string;
  takenAt: Date | null;
  source: "file" | "paste";
}

/** What a Replace put aside: Undo brings it back. */
interface Swap { sound: DraftSound; name: string; autoName: string; date: Date | null; autoDate: Date | null; dateHow: Draft["dateHow"] }

/** The one message at the top of the page. `name`s are what the person sees. */
export type Message =
  | { k: "unreadable" | "video" | "other" | "tooLarge" | "tooLargeSplit"; name: string }
  | { k: "tooLong"; name: string; len: string; max: string }
  | { k: "two"; b: string }
  | { k: "replaced"; a: string; b: string; swap: Swap }
  | { k: "discarded"; name: string; was: Draft }
  | { k: "notSaved" };

export interface Draft {
  sound: DraftSound | null;
  name: string;
  /** The name the file gave; a name equal to it is one nobody touched and follows a new file. */
  autoName: string;
  date: Date | null;
  autoDate: Date | null;
  dateHow: SoundDate["how"] | "mine";
  participants: string;
  topic: string;
  notes: string;
  /** Null is the usual language, or nothing when none is known. */
  language: string | null;
  photos: DraftPhoto[];
  /** The photo removed last, with Undo, until the photos change again. */
  undoPhoto: DraftPhoto | null;
  /** The first photo of the last drop that could not be opened. */
  badPhoto: string | null;
  message: Message | null;
  /** Rises when the page should put the cursor in Name. */
  focus: number;
}

export const emptyDraft = (): Draft => ({
  sound: null, name: "", autoName: "", date: null, autoDate: null, dateHow: "none", participants: "", topic: "", notes: "",
  language: null, photos: [], undoPhoto: null, badPhoto: null, message: null, focus: 0,
});

/** A file's name without its ending. */
export const baseName = (file: string): string => (file.lastIndexOf(".") > 0 ? file.slice(0, file.lastIndexOf(".")) : file);

/** A sound file takes the place of the one there (if any). What was typed stays; a name or date nobody touched follows the file. */
export function putSound(d: Draft, sound: DraftSound, second?: string): Draft {
  const swap: Swap | null = d.sound && !second ? { sound: d.sound, name: d.name, autoName: d.autoName, date: d.date, autoDate: d.autoDate, dateHow: d.dateHow } : null;
  const message: Message | null = second ? { k: "two", b: second } : swap ? { k: "replaced", a: d.sound!.file.name, b: sound.file.name, swap } : null;
  const nameFollows = d.name === d.autoName;
  const dateFollows = d.date === null || (d.autoDate !== null && +d.date === +d.autoDate);
  const name = nameFollows ? baseName(sound.file.name) : d.name;
  return {
    ...d, sound, message, focus: d.focus + 1,
    name, autoName: nameFollows ? name : d.autoName,
    ...(dateFollows ? { date: sound.date, autoDate: sound.date, dateHow: sound.how } : {}),
  };
}

/** By the time taken when every photo has one, else as added. */
const arrange = (photos: DraftPhoto[]): DraftPhoto[] => {
  const added = [...photos].sort((a, b) => a.id - b.id);
  return added.every((p) => p.takenAt) ? added.sort((a, b) => +a.takenAt! - +b.takenAt! || a.id - b.id) : added;
};

/** A photo taken in; it ends Undo. */
export const addPhoto = (d: Draft, photo: DraftPhoto): Draft => ({ ...d, photos: arrange([...d.photos, photo]), undoPhoto: null });

export const removePhoto = (d: Draft, id: number): Draft => {
  const photo = d.photos.find((p) => p.id === id);
  return photo ? { ...d, photos: d.photos.filter((p) => p !== photo), undoPhoto: photo, badPhoto: null } : d;
};

/** Puts the removed photo back in its place; the same file already there is not put twice. */
export const undoPhoto = (d: Draft): Draft => {
  const photo = d.undoPhoto;
  if (!photo) return d;
  return { ...d, photos: photo.key !== null && d.photos.some((p) => p.key === photo.key) ? d.photos : arrange([...d.photos, photo]), undoPhoto: null };
};

/** The earliest time a photo knows, or null. */
export const photosFrom = (d: Draft): Date | null => d.photos.reduce<Date | null>((a, p) => (p.takenAt && (!a || p.takenAt < a) ? p.takenAt : a), null);

export const refuse = (d: Draft, message: Message): Draft => ({ ...d, message });

export const setDate = (d: Draft, date: Date): Draft => ({ ...d, date, dateHow: "mine" });

/** An empty draft that remembers this one, so Undo can bring it all back. */
export const discard = (d: Draft, name: string): Draft => ({ ...emptyDraft(), focus: d.focus, message: { k: "discarded", name, was: d } });

/** Undo of Discard or Replace. After a Replace a name or date typed since stays; after a Discard, so do photos taken in since. */
export function undo(d: Draft): Draft {
  const m = d.message;
  if (m?.k === "discarded") {
    // Photos taken in since Discard stay with the old ones; the same file is not put twice.
    const since = d.photos.filter((p) => p.key === null || !m.was.photos.some((o) => o.key === p.key));
    return { ...m.was, photos: arrange([...m.was.photos, ...since]), message: null, focus: d.focus + 1 };
  }
  if (m?.k !== "replaced") return d;
  const { swap } = m;
  const keepName = d.name !== d.autoName;
  const keepDate = d.date !== null && (d.autoDate === null || +d.date !== +d.autoDate);
  return {
    ...d, sound: swap.sound, message: null, focus: d.focus + 1,
    name: keepName ? d.name : swap.name, autoName: swap.autoName,
    date: keepDate ? d.date : swap.date, autoDate: swap.autoDate, dateHow: keepDate ? d.dateHow : swap.dateHow,
  };
}

/** Every address the draft may still show or play: the sound and the photos, and what a message or Undo could bring back. */
export function heldUrls(d: Draft): string[] {
  const m = d.message;
  const back = m?.k === "replaced" ? m.swap.sound : m?.k === "discarded" ? m.was.sound : null;
  const was = m?.k === "discarded" ? m.was : null;
  return [d.sound?.url, back?.url, d.undoPhoto?.url, ...d.photos.map((p) => p.url), was?.undoPhoto?.url, ...(was?.photos ?? []).map((p) => p.url)]
    .filter((u): u is string => u !== undefined);
}

/** The name something not added yet is called: its own, or the placeholder. Null when nothing waits. */
export const waiting = (d: Draft, placeholder: string): string | null => (d.sound || d.photos.length > 0 ? d.name.trim() || placeholder : null);

/** What Add hands on, exactly as the page shows it. Nothing while no language is pressed. */
export function toInput(d: Draft, language: string | null): AddInput | null {
  if (!d.sound || !d.date || language === null) return null;
  return {
    sound: d.sound.file, name: d.name.trim() || baseName(d.sound.file.name), startedAt: d.date, seconds: d.sound.seconds,
    participants: d.participants, topic: d.topic, references: "", language, notes: d.notes,
    photos: d.photos.map((p) => ({ bytes: p.bytes, mime: p.mime, source: p.source, takenAt: p.takenAt })),
  };
}

/** The price shown under the page: credits and started minutes, null when the length is not known. Photos still on their way count. */
export const priceOf = (d: Draft, offer: Extract<Offer, { offered: true }>, coming = 0) => price(d.sound?.seconds ?? null, d.photos.length + coming, offer);
