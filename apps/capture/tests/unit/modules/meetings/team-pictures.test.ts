// A colleague's photo in the window: asked of Rust by its meeting id and name (`team_picture_get`), which answers its
// bytes; a refusal or any other answer is null; a name that is not a photo or an id that is not a colleague's is never
// asked; nothing is logged. The Meetings module names the command in one file and hands the reader on in one view.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { readTeamPicture } from "@/modules/meetings/lib/teamPictures";

const KARI_ID = "kari@example.com/budget-review_2026-12-18_150000";
const MODULE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../src/modules/meetings");

afterEach(() => {
  vi.mocked(invoke).mockReset();
  vi.restoreAllMocks();
});

describe("a colleague's photo in the window", () => {
  it("is asked of Rust by its meeting id and name, and its bytes come back", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(new Uint8Array([0xff, 0xd8, 0xff, 7]).buffer);
    const got = await readTeamPicture(KARI_ID, "photo_01.jpg");
    expect(Array.from(got ?? [])).toEqual([0xff, 0xd8, 0xff, 7]);
    expect(vi.mocked(invoke).mock.calls).toEqual([["team_picture_get", { id: KARI_ID, name: "photo_01.jpg" }]]);
  });

  it("is null when Rust refuses or answers anything else, and nothing is logged", async () => {
    const consoles = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    vi.mocked(invoke)
      .mockRejectedValueOnce("off")
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce("bytes")
      .mockResolvedValueOnce([1, 2, 3])
      .mockResolvedValueOnce(new ArrayBuffer(0));
    for (let i = 0; i < 5; i += 1) expect(await readTeamPicture(KARI_ID, "photo_02.png"), String(i)).toBeNull();
    for (const c of consoles) expect(c).not.toHaveBeenCalled();
  });

  it("never asks for a name that is not a photo or an id that is not a colleague's meeting", async () => {
    for (const name of ["transcript.txt", "../photo_01.jpg", "photo_01.gif", "PHOTO_01.JPG", "photo_01.jpg/x", ""]) {
      expect(await readTeamPicture(KARI_ID, name), name).toBeNull();
    }
    for (const id of ["budget-review_2026-12-18_150000", "a/b/c", "/budget-review_2026-12-18_150000", "kari@example.com/", ""]) {
      expect(await readTeamPicture(id, "photo_01.jpg"), id).toBeNull();
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("is named in one file of the Meetings module, and only its wiring view hands the reader on", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d)) {
        const p = join(d, e);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(MODULE);
    const rel = (f: string) => relative(MODULE, f).replace(/\\/g, "/");
    expect(files.filter((f) => readFileSync(f, "utf8").includes("team_picture_get")).map(rel)).toEqual(["lib/teamPictures.ts"]);
    expect(files.filter((f) => readFileSync(f, "utf8").includes("lib/teamPictures")).map(rel)).toEqual(["views/MeetingsView.tsx"]);
    const view = readFileSync(join(MODULE, "views/MeetingsView.tsx"), "utf8");
    for (const w of ["read: readTeamPicture", "readPreview: readTeamPicture", 'missingKey: "meetings.teamPictures.unavailable"', "teamPictures={teamPictures}"]) {
      expect(view, w).toContain(w);
    }
  });
});
