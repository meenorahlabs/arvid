// @vitest-environment jsdom
// The Meetings module's one reader of the disk (Ruling 4): lib/pictures.ts reads a meeting's picture with plugin-fs's
// readFile, `${MEETINGS_ROOT}/events/<id>/<name>` under Documents (baseDir: BaseDirectory.Document), never another
// form; only a lower-case photo_<n>.jpg or .png name in a meeting id that is one plain folder name reaches it, anything
// else answers null unread; a failed read answers null and logs no path, no name and no id. The picture's type follows
// its extension.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/plugin-fs", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/plugin-fs")>()), readFile: vi.fn() }));
import { BaseDirectory, readFile } from "@tauri-apps/plugin-fs";
import { pictureMime, readPicture } from "@/modules/meetings/lib/pictures";
import { MEETINGS_ROOT } from "@/modules/meetings/lib/root";

const ID = "customer-call-fjordlys_2026-11-12_081405";
const BYTES = new Uint8Array([137, 80, 78, 71]);
const read = vi.mocked(readFile);
let spies: Array<ReturnType<typeof vi.spyOn>>;
beforeEach(() => {
  read.mockReset().mockResolvedValue(BYTES);
  spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
});
afterEach(() => {
  vi.restoreAllMocks();
});
const logged = () =>
  spies.flatMap((s) => s.mock.calls.flat()).map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ""}` : String(a))).join("\n");

describe("reading a meeting's picture", () => {
  it("reads photo_01.jpg in the one form: the meetings folder, events, the id, the name, under Documents", async () => {
    await expect(readPicture(ID, "photo_01.jpg")).resolves.toBe(BYTES);
    expect(read.mock.calls).toStrictEqual([[`${MEETINGS_ROOT}/events/${ID}/photo_01.jpg`, { baseDir: BaseDirectory.Document }]]);
  });

  it("reads a .png and a number past 99 the same way", async () => {
    await readPicture(ID, "photo_02.png");
    await readPicture(ID, "photo_100.jpg");
    expect(read.mock.calls).toStrictEqual([
      [`${MEETINGS_ROOT}/events/${ID}/photo_02.png`, { baseDir: BaseDirectory.Document }],
      [`${MEETINGS_ROOT}/events/${ID}/photo_100.jpg`, { baseDir: BaseDirectory.Document }],
    ]);
  });

  it("a name that is not a lower-case photo_<n>.jpg or .png is never read", async () => {
    const bad = ["../x", "a/b", "photo_1.jpg/../x", "photo_01.gif", "photo_01.JPG", "photo_01.Png", "PHOTO_01.jpg", "", "photo_.jpg",
      "photo_01.jpeg", "xphoto_01.jpg", "photo_01.jpg ", "photo_01.png\n", "photo_01.jpg\\..\\x", "../photo_01.jpg"];
    for (const name of bad) {
      await expect(readPicture(ID, name), JSON.stringify(name)).resolves.toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("a meeting id that is not one plain folder name is never read", async () => {
    for (const id of ["", ".", "..", "a/b", "a\\b", "/abs", "../x"]) {
      await expect(readPicture(id, "photo_01.jpg"), JSON.stringify(id)).resolves.toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("a failed read answers null, never throws, and nothing logged names the path, the file or the meeting", async () => {
    read.mockRejectedValueOnce(new Error(`failed to open file at path: /Users/ann/Documents/${MEETINGS_ROOT}/events/${ID}/photo_03.jpg`));
    await expect(readPicture(ID, "photo_03.jpg")).resolves.toBeNull();
    read.mockRejectedValueOnce(`forbidden path: ${MEETINGS_ROOT}/events/${ID}/photo_04.png`);
    await expect(readPicture(ID, "photo_04.png")).resolves.toBeNull();
    await expect(readPicture("../x", "photo_05.jpg")).resolves.toBeNull();
    await expect(readPicture(ID, "../photo_06.jpg")).resolves.toBeNull();
    const text = logged();
    for (const s of [ID, "photo_0", "/Users/ann", "events/", "../x"]) expect(text, s).not.toContain(s);
  });

  it("the type follows the extension", () => {
    expect(pictureMime("photo_02.png")).toBe("image/png");
    expect(pictureMime("photo_01.jpg")).toBe("image/jpeg");
  });
});
