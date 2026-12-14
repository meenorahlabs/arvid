// The draft of the Add page, held by the Capture Activity so no screen change loses it. It takes what the person gives
// (a mixed drop sorted by `sortFiles`, one sound file read for its length and date), applies the pure steps of
// lib/addDraft, asks the platform's offer, and hands a finished draft to the added-files module.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useShell } from "@/shell/services";
import { photoTime, soundDate, type SoundDate } from "../lib/addedDates";
import { longestWords, refusal, sortFiles, takePicture, type Offer } from "../lib/addedInput";
import type { AddedFiles } from "../lib/addedTypes";
import { readSeconds } from "../lib/soundLength";
import {
  addPhoto, discard as discardStep, emptyDraft, heldUrls, putSound, refuse, removePhoto as removePhotoStep, setDate as setDateStep, toInput,
  undo as undoStep, undoPhoto as undoPhotoStep, waiting,
  type Draft, type DraftPhoto, type DraftSound, type Message,
} from "../lib/addDraft";

/** What the draft reads from the window. A test hands its own. */
export interface AddDeps {
  seconds: (file: File) => Promise<number | "unreadable" | null>;
  date: (file: File) => Promise<SoundDate>;
  /** The time a photo was taken, read from the file as it was given. */
  photoTime: (file: File) => Promise<Date | null>;
  /** The photo as the page keeps it: a JPEG or PNG, a HEIC one converted. */
  picture: (file: File) => ReturnType<typeof takePicture>;
  url: (blob: Blob) => string;
  release: (url: string) => void;
  now: () => Date;
}

const REAL: AddDeps = {
  seconds: readSeconds,
  date: (file) => soundDate(file, new Date()),
  photoTime,
  picture: (file) => takePicture(file),
  url: (blob) => URL.createObjectURL(blob),
  release: (url) => URL.revokeObjectURL(url),
  now: () => new Date(),
};

const NOT: Offer = { offered: false };
const none = () => () => {};
const OFFER_STALE_MS = 600_000;
const INDEX_WAIT_MS = 1_000;

/** What says two files are the same photo. */
const keyOf = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;

/** Whether an added meeting gets a page of its own: Index my meetings is on, or Arvid could not tell within a second. */
export async function meetingHasPage(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<true>((resolve) => { timer = setTimeout(() => resolve(true), INDEX_WAIT_MS); });
  const asked = Promise.resolve().then(() => invoke<{ enabled?: boolean }>("index_settings_get")).then((s) => s?.enabled !== false, () => true);
  try { return await Promise.race([asked, late]); } finally { clearTimeout(timer); }
}

export type Way = "choose" | "drop" | "paste";

export function useAddDraft({ added, usualLang, onLanguageUsed, deps, ready }: {
  added: AddedFiles | null;
  /** The language pressed for a new recording, or `null` when none is known. */
  usualLang: string | null;
  /** Called once with the language of a recording that was saved. */
  onLanguageUsed?: (code: string) => void;
  deps?: Partial<AddDeps>;
  /** The account is ready: the offer is asked for. */
  ready?: boolean;
}) {
  const { t, locale } = useShell();
  const d: AddDeps = { ...REAL, ...deps };
  const depsRef = useRef(d);
  depsRef.current = d;
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // Photos still being taken in, one after the other; Add waits for them and the price counts them. A new `epoch` (Discard,
  // a finished Add) lets go of the ones on their way.
  const [coming, setComing] = useState(0);
  const comingRef = useRef(0);
  const epoch = useRef(0);
  // Sound files are numbered as they are chosen. A good file is let go when a later one has already come in good; a refused
  // later one changes nothing, but its message is said once the earlier file, still being read, has come in.
  const started = useRef(0);
  const lastGood = useRef(0);
  const reading = useRef(0);
  const held = useRef<Message | null>(null);
  const line = useRef<Promise<void>>(Promise.resolve());
  const inflight = useRef(new Set<string>());
  const ids = useRef(0);
  const shown = useRef(0);
  const [, asked] = useState(0);
  const offer = useSyncExternalStore(added?.subscribe ?? none, () => added?.known() ?? NOT);
  const offerRef = useRef(offer);
  offerRef.current = offer;
  const recording = useSyncExternalStore(added?.subscribe ?? none, () => added?.recording() ?? false);
  const language = draft.language ?? usualLang;
  const usedRef = useRef(onLanguageUsed);
  usedRef.current = onLanguageUsed;
  const placeholder = t("capture.add.namePlaceholder");

  const askOffer = useCallback(async () => {
    if (!added) return;
    lastAsked.current = Date.now();
    await added.offer();
    asked((n) => n + 1);
  }, [added]);
  const lastAsked = useRef(0);
  useEffect(() => { void askOffer(); }, [askOffer, ready]);
  useEffect(() => {
    const onFocus = () => { if (Date.now() - lastAsked.current >= OFFER_STALE_MS) void askOffer(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [askOffer]);

  // An address is let go once, when a draft that held it has been replaced by one that does not: nothing then shows, plays
  // or can bring back its sound or photo. One that has not reached a draft yet is never let go here.
  const lastHeld = useRef(new Set<string>());
  useEffect(() => {
    const held = new Set(heldUrls(draft));
    for (const url of lastHeld.current) if (!held.has(url)) depsRef.current.release(url);
    lastHeld.current = held;
  }, [draft]);

  const refusedMessage = (why: "kind" | "empty" | "unreadable" | "too_large" | "too_long" | "video", file: File, seconds?: number | null): Message => {
    const name = file.name;
    if (why === "video") return { k: "video", name };
    if (why === "kind") return { k: "other", name };
    // Saving as m4a or mp3 makes a wav or flac smaller; a file that is compressed already has to be split.
    if (why === "too_large") return { k: /\.(m4a|mp3|ogg|opus|3gp)$/i.test(name) ? "tooLargeSplit" : "tooLarge", name };
    if (why === "too_long" && offerRef.current.offered) {
      return { k: "tooLong", name, len: longestWords(Math.ceil((seconds ?? 0) / 60), t, locale), max: longestWords(offerRef.current.maxMinutes, t, locale) };
    }
    return { k: "unreadable", name };
  };

  const take = useCallback(async (files: File[], how: Way): Promise<void> => {
    const o = offerRef.current;
    if (!o.offered || savingRef.current || files.length === 0) return;
    const mine = epoch.current;
    const sorted = await sortFiles(files, o.kinds);
    const order = sorted.sound ? ++started.current : started.current;
    if (sorted.sound) reading.current += 1;
    let message: Message | null = null;
    let sound: DraftSound | null = null;
    const file = sorted.sound;
    if (file) {
      const seconds = await depsRef.current.seconds(file);
      const why = refusal(file, seconds, o);
      if (why) message = refusedMessage(why, file, typeof seconds === "number" ? seconds : null);
      else {
        const when = await depsRef.current.date(file);
        const url = depsRef.current.url(file);
        sound = { file, seconds: typeof seconds === "number" ? seconds : null, url, date: when.date, how: when.how };
      }
    } else {
      const first = (...ws: string[]) => sorted.refused.find((r) => ws.includes(r.why))?.file;
      const video = first("video");
      const unread = first("sound_kind", "empty", "unreadable");
      const other = first("kind");
      if (video) message = refusedMessage("video", video);
      else if (unread) message = refusedMessage("unreadable", unread);
      else if (other) message = refusedMessage("kind", other);
    }
    if (sorted.sound) reading.current -= 1;
    // A file still being read when Add or Discard was pressed is let go, quietly, with the address made for it. So is one
    // that a later sound file has overtaken by coming in good; its photos stay.
    if (savingRef.current || epoch.current !== mine) { if (sound) depsRef.current.release(sound.url); return; }
    if (lastGood.current > order) { if (sound) depsRef.current.release(sound.url); sound = null; message = null; }
    const second = sorted.refused.find((r) => r.why === "second_sound")?.file.name;
    if (sound) {
      lastGood.current = order;
      const said = held.current;
      setDraft((cur) => { const next = putSound(cur, sound!, second); return said && next.message === null ? refuse(next, said) : next; });
    } else if (message) {
      if (reading.current > 0) held.current = message;
      setDraft((cur) => refuse(cur, message!));
    }
    if (reading.current === 0) held.current = null;
    if (sorted.photos.length && epoch.current === mine) takePhotos(sorted.photos, how, mine);
  }, [t, locale]); // eslint-disable-line react-hooks/exhaustive-deps

  const comingBy = (n: number) => { comingRef.current = Math.max(0, comingRef.current + n); setComing(comingRef.current); };
  const letGo = () => { epoch.current += 1; held.current = null; inflight.current.clear(); comingRef.current = 0; setComing(0); };

  /** Takes the photos in one after the other, each shown as soon as it is in. A file already there is skipped; a pasted one is new. */
  const takePhotos = (files: File[], how: Way, mine: number) => {
    const there = new Set(draftRef.current.photos.map((p) => p.key));
    const fresh = how === "paste" ? files : files.filter((f) => {
      const key = keyOf(f);
      if (there.has(key) || inflight.current.has(key)) return false;
      inflight.current.add(key);
      return true;
    });
    if (fresh.length === 0) return;
    setDraft((cur) => (cur.badPhoto ? { ...cur, badPhoto: null } : cur));
    comingBy(fresh.length);
    let named = false;
    line.current = line.current.then(async () => {
      for (const file of fresh) {
        if (epoch.current !== mine) return;
        try {
          const taken = await depsRef.current.photoTime(file);
          const pic = await depsRef.current.picture(file);
          if (epoch.current !== mine) return;
          if (pic.ok) {
            const url = depsRef.current.url(new Blob([pic.bytes], { type: pic.mime }));
            const pasted = how === "paste" && /^image\.\w+$/i.test(file.name);
            const photo: DraftPhoto = {
              id: ++ids.current, key: pasted ? null : keyOf(file), name: pasted ? t("capture.add.pasted") : file.name,
              bytes: pic.bytes, mime: pic.mime, url, takenAt: taken, source: pasted ? "paste" : "file",
            };
            setDraft((cur) => addPhoto(cur, photo));
          } else if (!named) {
            named = true;
            setDraft((cur) => ({ ...cur, badPhoto: file.name }));
          }
        } catch {
          if (!named) { named = true; setDraft((cur) => ({ ...cur, badPhoto: file.name })); }
        } finally {
          if (epoch.current === mine) { inflight.current.delete(keyOf(file)); comingBy(-1); }
        }
      }
    });
  };

  /** Files dropped on the window. On the page every file is taken; elsewhere only a drop with a sound file is, and the page is to
   *  be opened ("open"). While a live meeting starts or runs, or the page saves, nothing is. */
  const dropped = useCallback(async (files: File[]): Promise<"page" | "open" | null> => {
    const o = offerRef.current;
    if (!added || !o.offered || added.recording() || savingRef.current || files.length === 0) return null;
    if (shown.current > 0) { void take(files, "drop"); return "page"; }
    if (!(await sortFiles(files, o.kinds)).sound || added.recording()) return null;
    void take(files, "drop");
    return "open";
  }, [added, take]);

  const add = useCallback(async (): Promise<{ ok: true; folder: string } | { ok: false }> => {
    const cur = draftRef.current;
    const input = added ? toInput(cur, cur.language ?? usualLang) : null;
    if (!added || !input || savingRef.current || comingRef.current > 0) return { ok: false };
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await added.add(input);
      if (result.ok) {
        usedRef.current?.(input.language);
        letGo();
        setDraft(emptyDraft());
        return result;
      }
      setDraft((c) => refuse(c, result.why === "sound_unreadable" ? { k: "unreadable", name: cur.sound!.file.name } : { k: "notSaved" }));
      return { ok: false };
    } catch {
      setDraft((c) => refuse(c, { k: "notSaved" }));
      return { ok: false };
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [added, usualLang]);

  const set = useCallback((patch: Partial<Pick<Draft, "name" | "participants" | "topic" | "notes" | "language">>) => setDraft((cur) => ({ ...cur, ...patch })), []);

  return useMemo(() => ({
    draft, offer, recording, saving, language,
    waiting: waiting(draft, placeholder),
    /** Something not added yet, or a Discard that can still be undone: the page and its buttons stay whatever the offer says. */
    kept: waiting(draft, placeholder) !== null || draft.message?.k === "discarded",
    take, add, set,
    setDate: (date: Date) => setDraft((cur) => setDateStep(cur, date)),
    coming,
    removePhoto: (id: number) => setDraft((cur) => removePhotoStep(cur, id)),
    undoPhoto: () => setDraft(undoPhotoStep),
    /** The page tells that it is shown, so a drop on it is taken whatever it holds. Returns the way to say it is gone. */
    attach: () => { shown.current += 1; return () => { shown.current -= 1; }; },
    dropped,
    discard: () => { letGo(); setDraft((cur) => discardStep(cur, cur.name.trim() || placeholder)); },
    undo: () => setDraft(undoStep),
    closeMessage: () => setDraft((cur) => ({ ...cur, message: null })),
    askOffer,
  }), [draft, offer, recording, saving, coming, language, placeholder, take, add, set, askOffer, dropped]); // eslint-disable-line react-hooks/exhaustive-deps
}

export type AddDraft = ReturnType<typeof useAddDraft>;
