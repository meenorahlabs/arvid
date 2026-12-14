// What the person gives the page, before anything is saved: a mixed drop sorted into the one sound file and the photos,
// a photo taken in (a HEIC one becomes a JPEG), the length of the sound, and what it will cost.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { photoTime, soundDate } from "@/modules/capture/lib/addedDates";
import { longestWords, price, refusal, sortFiles, takePicture } from "@/modules/capture/lib/addedInput";
import { readSeconds } from "@/modules/capture/lib/soundLength";
import { nb } from "@/shell/i18n/nb";
import { makeT } from "@/shell/services";

const KINDS = ["m4a", "mp3", "wav", "flac", "ogg", "opus", "3gp"];
const OFFER = { offered: true as const, minute: 7, photo: 10, maxMinutes: 120, kinds: KINDS, maxBytes: 1000 };
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9];
const ftyp = (brand: string) => [0, 0, 0, 24, ...Buffer.from(`ftyp${brand}`), 0, 0, 0, 0];
const file = (name: string, bytes: number[] = [1, 2, 3], type = "") => new File([new Uint8Array(bytes)], name, { type });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("sorting what was dropped or chosen", () => {
  it("finds the one sound file and the photos in their order, and says why the rest is refused", async () => {
    const files = [
      file("IMG_2.HEIC", ftyp("heic")), file("Memo 12.M4A", ftyp("M4A ")), file("b.png", PNG, "image/png"), file("second.mp3"),
      file("call.mp4", ftyp("isom")), file("notes.docx"), file("none.wav", []), file("a.jpg", JPEG, "image/jpeg"),
    ];
    const got = await sortFiles(files, KINDS);
    expect(got.sound?.name).toBe("Memo 12.M4A");
    expect(got.photos.map((f) => f.name)).toEqual(["IMG_2.HEIC", "b.png", "a.jpg"]);
    expect(got.refused.map((r) => [r.file.name, r.why])).toEqual([
      ["second.mp3", "second_sound"], ["call.mp4", "video"], ["notes.docx", "kind"], ["none.wav", "empty"],
    ]);
  });

  it("tells a picture by its bytes, not by its name or mime type", async () => {
    const got = await sortFiles([file("no-ending", JPEG), file("wrong.m4a", PNG), file("photo.webp", [1, 2, 3]), file("x", [1, 2, 3], "image/gif")], KINDS);
    expect(got.photos.map((f) => f.name)).toEqual(["no-ending", "wrong.m4a", "photo.webp", "x"]);
    expect([got.sound, got.refused]).toEqual([null, []]);
  });

  it("a sound file of a kind Arvid does not take is told apart from a file that is no sound at all", async () => {
    const got = await sortFiles([file("old.wma"), file("phone.amr"), file("x.bin", [1], "audio/x-odd"), file("list.txt")], KINDS);
    expect(got.refused.map((r) => r.why)).toEqual(["sound_kind", "sound_kind", "sound_kind", "kind"]);
  });

  it("a file that can't be read is refused and the others go on", async () => {
    const gone = file("gone.jpg", JPEG);
    gone.slice = () => ({ arrayBuffer: async () => { throw new Error("gone"); } }) as unknown as Blob;
    const got = await sortFiles([gone, file("a.mp3")], KINDS);
    expect(got.refused.map((r) => r.why)).toEqual(["unreadable"]);
    expect(got.sound?.name).toBe("a.mp3");
  });
});

describe("taking a picture in", () => {
  const deps = (over: object = {}) => ({
    decode: vi.fn(async () => ({ width: 4032, height: 3024, source: {} as CanvasImageSource })),
    encodeJpeg: vi.fn(async () => new Uint8Array(JPEG)),
    ...over,
  });

  it("keeps a JPEG and a PNG as they are", async () => {
    const d = deps();
    expect(await takePicture(file("a", JPEG), d)).toEqual({ ok: true, bytes: new Uint8Array(JPEG), mime: "image/jpeg" });
    expect(await takePicture(file("b.jpg", PNG, "image/jpeg"), d)).toEqual({ ok: true, bytes: new Uint8Array(PNG), mime: "image/png" });
    expect(d.decode).not.toHaveBeenCalled();
  });

  it("makes a HEIC photo a JPEG of the same size, also without a mime type", async () => {
    for (const brand of ["heic", "heix", "mif1"]) {
      const d = deps();
      expect(await takePicture(file("IMG_1.heic", ftyp(brand)), d)).toEqual({ ok: true, bytes: new Uint8Array(JPEG), mime: "image/jpeg" });
      expect(d.encodeJpeg).toHaveBeenCalledWith(expect.objectContaining({ width: 4032 }), 4032, 3024, 0.92);
    }
  });

  it("says when it can't be opened here, also when the window never answers", async () => {
    const heic = () => file("IMG_1.heic", ftyp("heic"));
    const no = { ok: false, why: "cant_open" };
    expect(await takePicture(heic(), deps({ decode: async () => { throw new Error("x"); } }))).toEqual(no);
    expect(await takePicture(heic(), deps({ encodeJpeg: async () => { throw new Error("x"); } }))).toEqual(no);
    const decode = vi.fn(() => new Promise<never>(() => {}));
    const waiting = takePicture(heic(), deps({ decode }));
    await vi.waitFor(() => expect(decode).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await waiting).toEqual(no);
  });

  it("gives up too when the JPEG is never made, and leaves no timer running", async () => {
    const waiting = takePicture(file("IMG_1.heic", ftyp("heic")), deps({ encodeJpeg: () => new Promise<never>(() => {}) }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await waiting).toEqual({ ok: false, why: "cant_open" });
    expect(await takePicture(file("a.webp", [1, 2, 3]), deps())).toMatchObject({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("any other picture the window can open becomes a JPEG too", async () => {
    expect(await takePicture(file("a.webp", [1, 2, 3]), deps())).toEqual({ ok: true, bytes: new Uint8Array(JPEG), mime: "image/jpeg" });
  });
});

describe("the length of the sound", () => {
  class FakeAudio extends EventTarget { preload = ""; src = ""; duration = NaN; load() {} removeAttribute() {} }
  const start = (name: string) => {
    const audio = new FakeAudio();
    const types: string[] = [];
    const release = vi.fn();
    const seconds = readSeconds(file(name), {
      element: () => audio as unknown as HTMLAudioElement, url: (b: Blob) => { types.push(b.type); return "blob:1"; }, release,
    });
    return { audio, types, release, seconds };
  };

  it("reads it from an audio element, with the mime type the ending says", async () => {
    for (const [name, type] of [["a.m4a", "audio/mp4"], ["a.MP3", "audio/mpeg"], ["a.wav", "audio/wav"], ["a.flac", "audio/flac"], ["a.3gp", "audio/3gpp"]]) {
      const s = start(name);
      s.audio.duration = 2879.93;
      s.audio.dispatchEvent(new Event("loadedmetadata"));
      expect(await s.seconds, name).toBe(2879.93);
      expect(s.types, name).toEqual([type]);
      expect(s.release, name).toHaveBeenCalledWith("blob:1");
    }
    const ogg = start("a.opus");
    ogg.audio.dispatchEvent(new Event("error"));
    await ogg.seconds;
    expect(ogg.types[0]).toMatch(/^audio\/ogg/);
  });

  it("answers once: an answer stops the wait", async () => {
    const s = start("a.mp3");
    s.audio.duration = 60;
    s.audio.dispatchEvent(new Event("loadedmetadata"));
    expect(await s.seconds).toBe(60);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.release).toHaveBeenCalledTimes(1);
  });

  it("is not known after an odd number or no answer in 10 seconds; a file the window can't open says so", async () => {
    for (const odd of [Infinity, NaN, 0, -1]) {
      const s = start("a.mp3");
      s.audio.duration = odd;
      s.audio.dispatchEvent(new Event("loadedmetadata"));
      expect(await s.seconds, String(odd)).toBeNull();
    }
    const bad = start("a.mp3");
    bad.audio.dispatchEvent(new Event("error"));
    expect(await bad.seconds).toBe("unreadable");
    const silent = start("a.mp3");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await silent.seconds).toBeNull();
    expect(silent.release).toHaveBeenCalledTimes(1);
  });
});

describe("what it costs, and what is refused before anything is saved", () => {
  it("counts every started minute and every photo", () => {
    expect(price(2880, 0, OFFER)).toEqual({ minutes: 48, credits: 336 });
    expect(price(2880, 6, OFFER)).toEqual({ minutes: 48, credits: 396 });
    expect(price(2880.2, 0, OFFER)).toEqual({ minutes: 49, credits: 343 });
    expect(price(0.4, 0, OFFER)).toEqual({ minutes: 1, credits: 7 });
    expect(price(null, 6, OFFER)).toEqual({ minutes: null, credits: null });
  });

  it("refuses another kind, an empty, a too large and a too long file, and takes the limits themselves", () => {
    expect(refusal({ name: "a.M4A", size: 1000 }, 7200, OFFER)).toBeNull();
    expect(refusal({ name: "a.m4a", size: 1000 }, null, OFFER)).toBeNull();
    expect(refusal({ name: "a.mp4", size: 10 }, 10, OFFER)).toBe("kind");
    expect(refusal({ name: "m4a", size: 10 }, 10, OFFER)).toBe("kind");
    expect(refusal({ name: "a.m4a", size: 0 }, 10, OFFER)).toBe("empty");
    expect(refusal({ name: "a.m4a", size: 1001 }, 10, OFFER)).toBe("too_large");
    expect(refusal({ name: "a.m4a", size: 10 }, 7200.5, OFFER)).toBe("too_long");
  });

  it("an m4a, mp3 or wav the window can't open is refused; another kind goes on with its length not known", () => {
    for (const name of ["a.m4a", "a.MP3", "a.wav"]) expect(refusal({ name, size: 10 }, "unreadable", OFFER), name).toBe("unreadable");
    for (const name of ["a.flac", "a.ogg", "a.opus", "a.3gp"]) expect(refusal({ name, size: 10 }, "unreadable", OFFER), name).toBeNull();
  });

  it("the longest file is said in words from the platform's number", () => {
    const en = makeT("en");
    const nbT = ((key: string, p: Record<string, string | number> = {}) => (nb as Record<string, string>)[key].replace(/\{(\w+)\}/g, (_, k: string) => String(p[k]))) as typeof en;
    const rows: Array<[number, string, string]> = [
      [60, "1 hour", "1 time"], [120, "2 hours", "2 timer"], [150, "2.5 hours", "2,5 timer"], [300, "5 hours", "5 timer"],
      [133, "2 h 13 min", "2 t 13 min"], [30, "30 min", "30 min"],
    ];
    for (const [minutes, english, norwegian] of rows) {
      expect(longestWords(minutes, en, "en"), String(minutes)).toBe(english);
      expect(longestWords(minutes, nbT, "nb"), String(minutes)).toBe(norwegian);
    }
  });
});

describe("when it was", () => {
  const NOW = new Date(2026, 11, 7, 9, 0, 0);
  const saved = (name: string, at: Date | number, bytes: number[] = [1]) => new File([new Uint8Array(bytes)], name, { lastModified: +at });
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const box = (type: string, body: number[]) => [...u32(body.length + 8), ...Buffer.from(type), ...body];
  /** An m4a with a long sound part before the details, which hold the time it was made. */
  const m4a = (at: Date) => [...box("ftyp", [...Buffer.from("M4A ")]), ...box("mdat", Array(500).fill(7)), ...box("moov", box("mvhd", [0, 0, 0, 0, ...u32(+at / 1000 + 2_082_844_800), ...Array(88).fill(0)]))];
  const MADE = new Date(2026, 11, 3, 10, 2, 5);

  it("the time inside the file comes first, then a date in its name, then when it was saved, then today", async () => {
    const was = new Date(2026, 11, 5, 16, 40, 0);
    expect(await soundDate(saved("2026-11-30 08.15.m4a", was, m4a(MADE)), NOW)).toEqual({ date: MADE, how: "inside" });
    expect(await soundDate(saved("a.3gp", was, m4a(MADE)), NOW)).toEqual({ date: MADE, how: "inside" });
    expect(await soundDate(saved("Memo 2026-11-30 08.15.mp3", was), NOW)).toEqual({ date: new Date(2026, 10, 30, 8, 15), how: "name" });
    expect(await soundDate(saved("20261130_081500.wav", was), NOW)).toEqual({ date: new Date(2026, 10, 30, 8, 15), how: "name" });
    expect(await soundDate(saved("REC_20261130.mp3", was), NOW)).toEqual({ date: new Date(2026, 10, 30, 12, 0), how: "name" });
    expect(await soundDate(saved("REC_20261130_9912.mp3", was), NOW)).toEqual({ date: new Date(2026, 10, 30, 12, 0), how: "name" });
    expect(await soundDate(saved("Strandveien 12.mp3", was), NOW)).toEqual({ date: was, how: "saved" });
    expect(await soundDate(saved("Strandveien 12.mp3", 0), NOW)).toEqual({ date: NOW, how: "none" });
  });

  it("a date that can't be right is passed over", async () => {
    const was = new Date(2026, 11, 5, 16, 40, 0);
    for (const odd of [new Date(2030, 1, 1), new Date(1971, 1, 1)]) expect((await soundDate(saved("a.m4a", was, m4a(odd)), NOW)).how).toBe("saved");
    for (const name of ["2026-02-31.mp3", "2027-01-01.mp3", "20269999.mp3"]) expect((await soundDate(saved(name, was), NOW)).how, name).toBe("saved");
    expect((await soundDate(saved("a.m4a", was, [0, 0, 0, 0, 1, 2, 3, 4]), NOW)).how).toBe("saved");   // a damaged file ends, it does not go round
    expect((await soundDate(saved("a.mp3", new Date(2027, 1, 1)), NOW)).how).toBe("none");
  });

  it("walks over a box with a 64-bit size, as a phone writes the sound before the details", async () => {
    const big = (type: string, body: number[]) => [...u32(1), ...Buffer.from(type), ...u32(0), ...u32(body.length + 16), ...body];
    const long = [...box("ftyp", [...Buffer.from("M4A ")]), ...big("mdat", Array(500).fill(7)), ...box("moov", box("mvhd", [0, 0, 0, 0, ...u32(+MADE / 1000 + 2_082_844_800), ...Array(88).fill(0)]))];
    expect(await soundDate(saved("a.m4a", new Date(2026, 11, 5), long), NOW)).toEqual({ date: MADE, how: "inside" });
  });

  it("passes at most 64 boxes before it gives up on the time inside", async () => {
    const free = Array.from({ length: 65 }, () => box("free", []));
    const late = [...box("ftyp", [...Buffer.from("M4A ")]), ...free.flat(), ...box("moov", box("mvhd", [0, 0, 0, 0, ...u32(+MADE / 1000 + 2_082_844_800), ...Array(88).fill(0)]))];
    expect((await soundDate(saved("a.m4a", new Date(2026, 11, 5)), NOW)).how).toBe("saved");
    expect((await soundDate(saved("a.m4a", new Date(2026, 11, 5), late), NOW)).how).toBe("saved");
  });

  it("a photo's own time is read from the picture as it was before it became a JPEG", async () => {
    const exif = (text: string) => file("IMG.heic", [...ftyp("heic"), ...Array(1000).fill(0), ...Buffer.from(text)]);
    expect(await photoTime(exif("x2026:12:03 10:20:00 y 2026:12:03 10:11:30\0"))).toEqual(new Date(2026, 11, 3, 10, 11, 30));
    expect(await photoTime(exif("no time"))).toBeNull();
    expect(await photoTime(exif("2026:13:40 10:11:30"))).toBeNull();
  });
});
