// The Meetings module (Ruling 19): in both builds' sidebars right after Capture (registry.ts and registry.open.ts
// read as files, so each run checks every registry it can see: the open copy has only registry.open.ts); a View, a Home
// card and a Settings section, no Activity; its meetings folder is Capture's in this build; Open
// folder opens exactly the meeting's own folder, never throws and never logs it; and the boundary: the module reaches
// Tauri only through lib/tauriIndex.ts (the index commands), lib/folder.ts (the opener) and lib/pictures.ts (a
// meeting's pictures: readFile and BaseDirectory alone), names the seven commands in lib/client.ts alone and never
// writes markup.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODULES } from "@/shell/registry";
import { meetings } from "@/modules/meetings";
import { CAPTURE_ROOT } from "@/modules/capture/storage";
import { MEETINGS_ROOT } from "@/modules/meetings/lib/root";
import { meetingFolderPath, meetingsFolderPath, openMeetingFolder, openMeetingsFolder } from "@/modules/meetings/lib/folder";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../src");
const MODULE_DIR = path.join(SRC, "modules", "meetings");
const ID = "weekly-with-acme_2026-11-03_130000";

function sources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}
const rel = (file: string) => path.relative(MODULE_DIR, file).split(path.sep).join("/");
const read = (file: string) => fs.readFileSync(file, "utf8");
/** Comments blanked (the same regex-level strip as i18n.test.ts), so a name in a comment does not count. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
function specifiers(source: string): string[] {
  const out: string[] = [];
  for (const re of [/\bfrom\s+["']([^"']+)["']/g, /\bimport\s+["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g]) {
    for (const m of source.matchAll(re)) out.push(m[1]);
  }
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the Meetings module", () => {
  it("is listed right after Capture in this build's registry", () => {
    const ids = MODULES.map((m) => m.id);
    expect(ids).toContain("capture");
    expect(ids.indexOf("meetings")).toBe(ids.indexOf("capture") + 1);
  });

  it("registry.ts and registry.open.ts both list it right after capture", () => {
    const files = ["registry.ts", "registry.open.ts"].map((f) => path.join(SRC, "shell", f)).filter((f) => fs.existsSync(f));
    expect(files.map((f) => path.basename(f))).toContain("registry.open.ts");
    for (const file of files) {
      const text = read(file);
      expect(text, path.basename(file)).toMatch(/^import \{ meetings \} from "@\/modules\/meetings";$/m);
      const list = (/MODULES[^=]*=\s*\[([^\]]*)\]/.exec(text)?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      expect(list[list.indexOf("capture") + 1], path.basename(file)).toBe("meetings");
    }
  });

  it("is a View, a Home card and a Settings section, nothing else: no Activity, no bar, no storage, no window", () => {
    expect(Object.keys(meetings).sort()).toEqual(["View", "home", "icon", "id", "settings", "title"]);
    expect(Object.keys(meetings.home ?? {})).toEqual(["cards"]);
    expect(Object.keys(meetings.settings ?? {})).toEqual(["Section", "section"]);
    expect(typeof meetings.settings?.Section).toBe("function");
    expect(meetings.settings?.section).toBe("meetings");
    expect(meetings.id).toBe("meetings");
    expect(meetings.title).toBe("meetings.title");
    expect(meetings.icon).toBeTruthy();
    expect(typeof meetings.View).toBe("function");
  });

  it("opens folders under this build's meetings folder, Capture's", () => {
    expect(MEETINGS_ROOT).toBe(CAPTURE_ROOT);
  });

  it("a meeting's folder is Documents, the root, events and the id, with the system's separator", () => {
    const mac = `/Users/ann/Documents/${MEETINGS_ROOT}/events/${ID}`;
    expect(meetingFolderPath("/Users/ann/Documents", ID)).toBe(mac);
    expect(meetingFolderPath("/Users/ann/Documents/", ID)).toBe(mac);
    const win = `C:\\Users\\ann\\Documents\\${MEETINGS_ROOT}\\events\\${ID}`;
    expect(meetingFolderPath("C:\\Users\\ann\\Documents", ID)).toBe(win);
    expect(meetingFolderPath("C:\\Users\\ann\\Documents\\", ID)).toBe(win);
  });

  it("Open folder opens that folder; a failure never throws and never logs the folder", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const docs = async () => "/Users/ann/Documents";
    const openPath = vi.fn(async (_p: string) => {});
    await openMeetingFolder(ID, { documentDir: docs, openPath });
    expect(openPath.mock.calls).toEqual([[`/Users/ann/Documents/${MEETINGS_ROOT}/events/${ID}`]]);
    openPath.mockRejectedValueOnce(new Error(`not allowed: /Users/ann/Documents/${MEETINGS_ROOT}/events/${ID}`));
    await expect(openMeetingFolder(ID, { documentDir: docs, openPath })).resolves.toBeUndefined();
    const notCalled = vi.fn(async (_p: string) => {});
    await expect(openMeetingFolder(ID, { documentDir: async () => { throw new Error(`no ${ID}`); }, openPath: notCalled })).resolves.toBeUndefined();
    expect(notCalled).not.toHaveBeenCalled();
    const logged = spies.flatMap((s) => s.mock.calls.flat()).map((a) => (a instanceof Error ? `${a.message} ${a.stack ?? ""}` : String(a))).join("\n");
    expect(logged).not.toContain(ID);
    expect(logged).not.toContain("/Users/ann");
  });

  it("the meetings folder is Documents, the root and events; opening it never throws and never logs it", async () => {
    expect(meetingsFolderPath("/Users/ann/Documents/")).toBe(`/Users/ann/Documents/${MEETINGS_ROOT}/events`);
    expect(meetingsFolderPath("C:\\Users\\ann\\Documents")).toBe(`C:\\Users\\ann\\Documents\\${MEETINGS_ROOT}\\events`);
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const openPath = vi.fn(async (_p: string) => {});
    await openMeetingsFolder({ documentDir: async () => "/Users/ann/Documents", openPath });
    expect(openPath.mock.calls).toEqual([[`/Users/ann/Documents/${MEETINGS_ROOT}/events`]]);
    openPath.mockRejectedValueOnce(new Error("not allowed: /Users/ann/Documents"));
    await expect(openMeetingsFolder({ documentDir: async () => "/Users/ann/Documents", openPath })).resolves.toBeUndefined();
    expect(spies.flatMap((s) => s.mock.calls.flat()).map(String).join("\n")).not.toContain("/Users/ann");
  });

  it("an id that is not one plain folder name is never opened", async () => {
    const openPath = vi.fn(async (_p: string) => {});
    for (const bad of ["", ".", "..", "../x", "a/b", "a\\b", "/abs"]) {
      await openMeetingFolder(bad, { documentDir: async () => "/Users/ann/Documents", openPath });
    }
    expect(openPath).not.toHaveBeenCalled();
  });

  describe("the boundary", () => {
    const files = sources(MODULE_DIR);

    it("reaches Tauri only through lib/tauriIndex.ts, lib/tauriName.ts (the rename's two commands), lib/tauriSharing.ts (who sees a meeting), lib/tauriTeam.ts (the fetch the screen asks), lib/teamPictures.ts (a colleague's photo), lib/folder.ts and lib/pictures.ts, whose one reader of the disk is readFile with BaseDirectory", () => {
      expect(files.length).toBeGreaterThanOrEqual(6);
      const seen: Record<string, string[]> = {};
      for (const file of files) {
        const tauri = specifiers(stripComments(read(file))).filter((s) => s.startsWith("@tauri-apps/"));
        if (tauri.length > 0) seen[rel(file)] = [...new Set(tauri)].sort();
      }
      expect(seen).toEqual({
        "lib/folder.ts": ["@tauri-apps/api/path", "@tauri-apps/plugin-opener"],
        "lib/pictures.ts": ["@tauri-apps/plugin-fs"],
        "lib/tauriName.ts": ["@tauri-apps/api/core"],
        "lib/tauriSharing.ts": ["@tauri-apps/api/core"],
        "lib/tauriTeam.ts": ["@tauri-apps/api/core"],
        "lib/teamPictures.ts": ["@tauri-apps/api/core"],
        "lib/tauriIndex.ts": ["@tauri-apps/api/core", "@tauri-apps/api/event"],
      });
      // The fs plugin is reached by plain named imports alone (no namespace, default, type-only or dynamic import, no
      // re-export, no renaming), and the names are exactly readFile and BaseDirectory.
      const pictures = stripComments(read(path.join(MODULE_DIR, "lib", "pictures.ts")));
      const named = [...pictures.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*["']@tauri-apps\/plugin-fs["']/g)];
      expect(named.length).toBe(specifiers(pictures).filter((s) => s === "@tauri-apps/plugin-fs").length);
      const names = named.flatMap((m) => m[1].split(",")).map((n) => n.trim()).filter(Boolean);
      expect([...new Set(names)].sort()).toEqual(["BaseDirectory", "readFile"]);
    });

    it("writes no markup: no dangerouslySetInnerHTML, innerHTML, outerHTML or insertAdjacentHTML", () => {
      for (const file of files) {
        expect(stripComments(read(file)), rel(file)).not.toMatch(/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML/);
      }
    });

    it("names the ten commands and the event in lib/client.ts alone", () => {
      const NAME = /["'`](index_(?:status|scan|rebuild|list|search|meeting|lines|settings_get|settings_set|open_folder)|index:progress)["'`]/g;
      const where: Record<string, string[]> = {};
      for (const file of files) {
        const found = [...stripComments(read(file)).matchAll(NAME)].map((m) => m[1]);
        if (found.length > 0) where[rel(file)] = [...new Set(found)].sort();
      }
      expect(where).toEqual({
        "lib/client.ts": ["index:progress", "index_lines", "index_list", "index_meeting", "index_open_folder", "index_rebuild", "index_scan", "index_search", "index_settings_get", "index_settings_set", "index_status"],
      });
    });
  });
});
