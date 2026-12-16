// What the person reads: words, never file names, and nothing smaller than 12 px.
// - No component sets a text size under 12 px (`text-[9px]` … `text-[11px]`) or an `uppercase` label; the one exception
//   is the step number inside connect-step's 20 px circle, which is a digit, not a label.
// - No English or Norwegian word holds a meeting file's name (`notes.txt`, `photo_03.jpg`, …).
// - The Capture module is "Meeting" ("Møte") wherever its title shows; every module's title is a word key.
// - A picture is "Photo 3" or "Screenshot 3", from its file's number.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { makeT } from "@/shell/services";
import { MODULES } from "@/shell/registry";
import { pictureNumber } from "@/lib/pictureNumber";
import { pictureWord } from "@/modules/capture/lib/pictureWord";
import { photoWord } from "@/modules/meetings/lib/format";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));
function tsx(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "vendor" ? [] : tsx(p);
    return e.name.endsWith(".tsx") ? [p] : [];
  });
}
const SMALL = /text-\[(?:[0-9]|10|11)(?:\.\d+)?px\]/;
const ALLOWED_SMALL = [{ file: "modules/capture/views/connect-step.tsx", has: "rounded-full" }];

describe("words and size", () => {
  it("no component sets a text under 12 px or an uppercase label", () => {
    const found: string[] = [];
    for (const f of tsx(SRC)) {
      const rel = path.relative(SRC, f);
      fs.readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*)/.test(line)) return;
        const small = SMALL.test(line) && !ALLOWED_SMALL.some((a) => a.file === rel && line.includes(a.has));
        if (small || /["\s]uppercase["\s]/.test(line)) found.push(`${rel}:${i + 1}`);
      });
    }
    expect(found).toEqual([]);
  });

  it("no word names a meeting file", () => {
    const FILE = /\b[\w-]+\.(txt|json|mp3|m4a|jpe?g|png)\b/i;
    for (const table of [en, nb] as Record<string, string>[]) {
      expect(Object.entries(table).filter(([, v]) => FILE.test(v)).map(([k]) => k)).toEqual([]);
    }
  });

  it("the Capture module is Meeting, Møte in Norwegian; every title is a word key", () => {
    const capture = MODULES.find((m) => m.id === "capture")!;
    expect(makeT("en")(capture.title)).toBe("Meeting");
    expect(nb[capture.title]).toBe("Møte");
    for (const m of MODULES) expect(Object.keys(en), m.id).toContain(m.title);
  });

  it("a picture is named by its number, never its file", () => {
    const t = makeT("en");
    expect(pictureNumber("photo_03.jpg")).toBe(3);
    expect(pictureNumber("notes.txt")).toBeNull();
    expect(pictureWord({ file: "photo_03.jpg" }, t)).toBe("Photo 3");
    expect(pictureWord({ file: "photo_12.png", kind: "screenshot" }, t)).toBe("Screenshot 12");
    expect(pictureWord({ file: "odd.png" }, t)).toBe("Photo");
    expect(photoWord("Bilde", "photo_07.jpg")).toBe("Bilde 7");
    expect(photoWord("Bilde", null)).toBe("Bilde");
  });
});
