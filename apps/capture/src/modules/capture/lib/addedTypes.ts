// What the added-files module gives the page and the session's context. The module itself lives under
// activity/direct/, which only the open build's files may import, so the types the context names are here.
import type { AddedFilesService } from "@/shell/contract";
import type { Offer } from "./addedInput";

export type { Offer } from "./addedInput";

/** One meeting to save from an added sound file and the photos beside it. */
export interface AddInput {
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
  photos: Array<{ bytes: Uint8Array; mime: string; source: "file" | "paste"; takenAt: Date | null }>;
  onCopied?: (bytes: number) => void;
}

export type AddResult = { ok: true; folder: string } | { ok: false; why: "sound_unreadable" | "not_saved" };

export interface AddedFiles extends Omit<AddedFilesService, "topUp"> {
  /** What Arvid knows now, from what was kept; the page is there without internet. */
  known(): Offer;
  /** Asks the platform and gives what is known afterwards. */
  offer(): Promise<Offer>;
  /** Saves the meeting and answers; the sending goes on by itself. */
  add(input: AddInput): Promise<AddResult>;
  /** A live meeting is starting or running. */
  recording(): boolean;
  /** The session tells that a live meeting started or ended; `recording()` has changed. */
  recordingChanged(): void;
}

/** What the session gives the module: nothing of the module's own, only what the session knows. */
export interface AddedFilesArgs {
  appVersion: string;
  /** A live meeting is starting or running. */
  recording: boolean;
  onTrace: (type: string, data?: unknown) => void;
  /** A folder was saved (`done` false) or finished (`done` true). */
  changed: (folder: string, done: boolean) => void;
}
