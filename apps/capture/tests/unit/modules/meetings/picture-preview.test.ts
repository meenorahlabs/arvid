// @vitest-environment jsdom
// The Meetings page's preview of a picture reads the smaller copy the index helper keeps for it first,
// `<meetings folder>/events/<id>/.thumbnails/<name>.jpg` under Documents (the copy of photo_02.png is photo_02.png.jpg),
// and reads the picture itself, as lib/pictures.ts reads it, when the copy cannot be read or is empty. The full view
// keeps reading the original (full-view.test.tsx). A failed copy logs nothing; only a failed original logs the one fixed
// line, never a path, a name or an id.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/plugin-fs", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/plugin-fs")>()), readFile: vi.fn() }));
import { BaseDirectory, readFile } from "@tauri-apps/plugin-fs";
import { readPicturePreview } from "@/modules/meetings/lib/pictures";
import { MEETINGS_ROOT } from "@/modules/meetings/lib/root";

const ID = "customer-call-fjordlys_2026-11-12_081405";
const COPY = new Uint8Array([0xff, 0xd8, 0xff, 1]);
const ORIGINAL = new Uint8Array([137, 80, 78, 71]);
const DOCS = { baseDir: BaseDirectory.Document };
const read = vi.mocked(readFile);
let spies: Array<ReturnType<typeof vi.spyOn>>;
beforeEach(() => {
  read.mockReset();
  spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
});
afterEach(() => {
  vi.restoreAllMocks();
});
const logged = () =>
  spies.flatMap((s) => s.mock.calls.flat()).map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ""}` : String(a))).join("\n");
const copyOf = (name: string) => `${MEETINGS_ROOT}/events/${ID}/.thumbnails/${name}.jpg`;
const originalOf = (name: string) => `${MEETINGS_ROOT}/events/${ID}/${name}`;

describe("the preview reads the saved copy first", () => {
  it("reads .thumbnails/<name>.jpg in the meeting folder, under Documents, and nothing else when it is there", async () => {
    read.mockResolvedValue(COPY);
    await expect(readPicturePreview(ID, "photo_01.jpg")).resolves.toBe(COPY);
    expect(read.mock.calls).toStrictEqual([[copyOf("photo_01.jpg"), DOCS]]);
  });

  it("a .png's copy is its whole name plus .jpg", async () => {
    read.mockResolvedValue(COPY);
    await readPicturePreview(ID, "photo_02.png");
    expect(read.mock.calls).toStrictEqual([[`${MEETINGS_ROOT}/events/${ID}/.thumbnails/photo_02.png.jpg`, DOCS]]);
  });

  it("when the copy cannot be read, the picture itself is read, and nothing is logged", async () => {
    read
      .mockRejectedValueOnce(new Error(`failed to open file at path: /Users/ann/Documents/${copyOf("photo_03.jpg")}`))
      .mockResolvedValueOnce(ORIGINAL);
    await expect(readPicturePreview(ID, "photo_03.jpg")).resolves.toBe(ORIGINAL);
    expect(read.mock.calls).toStrictEqual([[copyOf("photo_03.jpg"), DOCS], [originalOf("photo_03.jpg"), DOCS]]);
    expect(logged()).toBe("");
  });

  it("an empty copy counts as none: the picture itself is read", async () => {
    read.mockResolvedValueOnce(new Uint8Array(0)).mockResolvedValueOnce(ORIGINAL);
    await expect(readPicturePreview(ID, "photo_04.png")).resolves.toBe(ORIGINAL);
    expect(read.mock.calls).toStrictEqual([[copyOf("photo_04.png"), DOCS], [originalOf("photo_04.png"), DOCS]]);
  });

  it("when both fail: null, never a throw, and only the one fixed line, naming no path, file or meeting", async () => {
    read.mockRejectedValue(new Error(`forbidden path: ${copyOf("photo_05.jpg")}`));
    await expect(readPicturePreview(ID, "photo_05.jpg")).resolves.toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    const text = logged();
    expect(text).toBe("meetings: picture read failed");
    for (const s of [ID, "photo_0", ".thumbnails", "/Users/ann", "events/"]) expect(text, s).not.toContain(s);
  });

  it("a name or a meeting id that the picture itself may not have is never read, copy or not", async () => {
    read.mockResolvedValue(COPY);
    for (const name of ["../x", "photo_01.JPG", "photo_01.gif", ".thumbnails/photo_01.jpg.jpg", "photo_01.jpg.jpg", ""]) {
      await expect(readPicturePreview(ID, name), JSON.stringify(name)).resolves.toBeNull();
    }
    for (const id of ["", ".", "..", "a/b", "a\\b"]) {
      await expect(readPicturePreview(id, "photo_01.jpg"), JSON.stringify(id)).resolves.toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
  });
});
