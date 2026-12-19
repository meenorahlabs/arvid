// The files of "Open in…" log nothing and keep to their parts: the pure builder (lib/assistantLink.ts), the commands
// (lib/openInCommands.ts), the remembered pick (lib/openInPick.ts), the view (components/blocks/open-in-menu.tsx) and
// the two hooks (Capture's hooks/useOpenInLinks.ts, Meetings' hooks/useOpenInPage.ts) write nothing to the console or
// a trace; of them only the commands file reaches Tauri's core and only the store names the window's storage; the
// after-meeting words are read by the builder alone, and Meetings' files name no Capture key of their own.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../src");
const read = (rel: string) => readFileSync(path.join(SRC, rel), "utf8");
const FILES = [
  "lib/assistantLink.ts",
  "lib/openInCommands.ts",
  "lib/openInPick.ts",
  "components/blocks/open-in-menu.tsx",
  "modules/capture/hooks/useOpenInLinks.ts",
  "modules/meetings/hooks/useOpenInPage.ts",
];

describe("the files of Open in…", () => {
  for (const file of FILES) {
    it(`${file} writes nothing to the console or a trace`, () => {
      expect(read(file)).not.toMatch(/console\.|trace\(|onTrace/);
    });
  }

  it("only the commands file reaches Tauri's core, and only the store names the window's storage", () => {
    expect(FILES.filter((f) => read(f).includes("@tauri-apps/api/core"))).toEqual(["lib/openInCommands.ts"]);
    expect(FILES.filter((f) => read(f).includes("localStorage"))).toEqual(["lib/openInPick.ts"]);
  });

  it("the after-meeting words are read by the builder alone, and Meetings' files name no capture key", () => {
    expect(FILES.filter((f) => read(f).includes("capture.assistant.after"))).toEqual(["lib/assistantLink.ts"]);
    for (const f of ["modules/meetings/hooks/useOpenInPage.ts", "modules/meetings/views/MeetingPage.tsx", "modules/meetings/views/MeetingsScreen.tsx"]) {
      expect(read(f), f).not.toMatch(/["']capture\./);
    }
  });
});
