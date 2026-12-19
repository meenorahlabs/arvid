// The meeting screen's own files (the widths, the dot, the sheet's state, the work area, Capture's strip part and its
// part of Settings) log nothing, call nothing in Rust and store nothing: the sheet's state lives in Capture's Activity
// for one meeting and nowhere else, and nothing about the layout reaches a log line. The one file that keeps the
// person's start choice (lib/transcriptStart.ts) uses this computer's localStorage and nothing else of the list. The
// notes sheet's own files (the writers' shape and placing rule, and the box an entry is drawn as) are held the same
// way, so nothing an assistant wrote reaches a log line.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../src/modules/capture");
const FILES = ["lib/sheetLayout.ts", "lib/transcriptDot.ts", "hooks/useSheetState.ts", "views/transcript-sheet.tsx", "views/strip-part.tsx", "views/settings-section.tsx", "lib/noteSheet.ts", "views/sheet-entry.tsx"];
const NEVER = ["console.", "invoke(", "localStorage", "sessionStorage", "onTrace", "@tauri-apps/"];

describe("the meeting screen's own files", () => {
  for (const file of FILES) {
    it(`${file} logs nothing, calls nothing in Rust and stores nothing`, () => {
      const text = readFileSync(path.join(SRC, file), "utf8");
      expect(NEVER.filter((word) => text.includes(word))).toEqual([]);
    });
  }

  it("lib/transcriptStart.ts logs nothing and calls nothing in Rust; of storage it uses localStorage only", () => {
    const text = readFileSync(path.join(SRC, "lib/transcriptStart.ts"), "utf8");
    expect(NEVER.filter((word) => word !== "localStorage" && text.includes(word))).toEqual([]);
  });
});
