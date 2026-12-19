// "Open in…" offers Claude, Cowork and Codex; Claude Code is not one of them. No `claude://code` link is anywhere in
// Arvid's webview or Rust sources, and the words "Claude Code" are in none of the Open-in files nor in the button's
// words, in English or Norwegian. Settings' "Copy for Claude Code" and the plugin's own help are not part of "Open
// in…" and keep their words.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const APP = fileURLToPath(new URL("../../../../../", import.meta.url));
const OPEN_IN = [
  "src-tauri/src/assistant_link.rs",
  "src-tauri/src/assistant_link_tests.rs",
  "src-tauri/src/edition_settings_tests.rs",
  "src/lib/assistantLink.ts",
  "src/lib/openInCommands.ts",
  "src/lib/openInPick.ts",
  "src/components/blocks/open-in-menu.tsx",
  "src/modules/capture/hooks/useOpenInLinks.ts",
  "src/modules/meetings/hooks/useOpenInPage.ts",
];

function files(dir: string, ends: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return files(p, ends);
    return ends.test(e.name) ? [p] : [];
  });
}

describe("no Claude Code in Open in…", () => {
  it("no claude://code link anywhere under src/ and src-tauri/src/", () => {
    const rust = files(path.join(APP, "src-tauri/src"), /\.rs$/);
    const web = files(path.join(APP, "src"), /\.(ts|tsx|js|mjs)$/);
    expect(rust.length).toBeGreaterThan(100);
    expect(web.length).toBeGreaterThan(100);
    const found = [...rust, ...web].filter((f) => fs.readFileSync(f, "utf8").includes("claude://code")).map((f) => path.relative(APP, f));
    expect(found).toEqual([]);
  });

  it("the Open-in files and the button's words never name Claude Code", () => {
    for (const rel of OPEN_IN) expect(fs.readFileSync(path.join(APP, rel), "utf8"), rel).not.toContain("Claude Code");
    for (const table of [en, nb] as Record<string, string>[]) {
      const words = Object.entries(table).filter(([k]) => k.startsWith("capture.assistant."));
      expect(words.length).toBeGreaterThanOrEqual(5);
      expect(words.filter(([, v]) => v.includes("Claude Code"))).toEqual([]);
    }
  });
});
