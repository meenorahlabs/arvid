import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// `packages/core` never carries a product's identity (arvid-shell-spec.md
// §6.1): no directory name, product name, user-visible copy or shortcut. This
// scan pins that rule with an allowlist of the exact lines that break it
// today — the debt register of §6.2. Shrinking it is the follow-up; nothing in
// core changes here (every core change is a broadcaster change), which is why
// the test lives in apps/capture.
//
// The register is kept honest in both directions: a new match outside it
// fails, and a register line that no longer exists fails too, so paid-off debt
// cannot linger as a stale entry.

const CORE_SRC = fileURLToPath(new URL("../../../../../packages/core/src", import.meta.url));

const IDENTITY = /arvid-capture|arvid-broadcaster|Arvid |⌘|\$DOCUMENT/;

// file (relative to packages/core/src) -> the exact trimmed lines allowed to match
const REGISTER: Readonly<Record<string, readonly string[]>> = {
  "hooks/useAudioRecord.ts": ['rootDir: string = "arvid-broadcaster/events",'],
  "hooks/useNotesSave.ts": ['rootDir: string = "arvid-broadcaster/events",'],
  "hooks/useSummarySave.ts": [
    "// ~/Documents/arvid-broadcaster/events/<folder>/summary_<lang>.txt.",
    'rootDir: string = "arvid-broadcaster/events",',
  ],
  "hooks/useTranscriptSave.ts": [
    "// to a per-event folder under ~/Documents/arvid-broadcaster/events/.",
    'rootDir: string = "arvid-broadcaster/events",',
  ],
  "hooks/useTranslationSave.ts": ['rootDir: string = "arvid-broadcaster/events",'],
  "lib/languages.ts": [
    "*  accepts de/pl/zh (via the inline `_` recognizer), which Arvid (apps/capture) offers",
  ],
  "lib/relay-events.ts": ['return "Server rejected the token — check it in Settings ⌘,";'],
  "lib/sync-api.ts": ['rootDir: string; // e.g. "arvid-capture/events"'],
  "lib/transcript.ts": ["*  the directory under ~/Documents/arvid-broadcaster/events/ for both the"],
};

/** Register files that are closed in the open build; a register entry is skipped
 *  only when its file is absent (never in the full repo). */
const CLOSED_IN_OPEN_BUILD = new Set(["lib/sync-api.ts"]);

function collectSources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSources(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = collectSources(CORE_SRC);
const rel = (file: string) => path.relative(CORE_SRC, file).split(path.sep).join("/");

describe("packages/core carries no product identity", () => {
  it("scans at least one core source file", () => {
    expect(files.length).toBeGreaterThanOrEqual(1);
  });

  it("no identity literal outside the register", () => {
    for (const file of files) {
      const allowed = REGISTER[rel(file)] ?? [];
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!IDENTITY.test(line)) return;
        expect(
          allowed.includes(line.trim()),
          `packages/core/src/${rel(file)}:${i + 1} carries product identity: ${line.trim()}`,
        ).toBe(true);
      });
    }
  });

  it("every register line still exists (remove paid-off debt from the register)", () => {
    for (const [file, lines] of Object.entries(REGISTER)) {
      const full = path.join(CORE_SRC, file);
      if (CLOSED_IN_OPEN_BUILD.has(file) && !fs.existsSync(full)) continue;
      expect(fs.existsSync(full), `register names a missing file: ${file}`).toBe(true);
      const trimmed = fs.readFileSync(full, "utf8").split("\n").map((l) => l.trim());
      for (const line of lines) {
        expect(trimmed.includes(line), `${file} no longer contains: ${line}`).toBe(true);
      }
    }
  });

  it("the identity pattern flags each literal family and passes neutral text", () => {
    const banned = [
      'rootDir = "arvid-capture/events"',
      "~/Documents/arvid-broadcaster/events",
      "title={`Arvid ${appVersion}`}",
      "check it in Settings ⌘,",
      '"$DOCUMENT/arvid-capture/**"',
    ];
    const allowed = [
      'import { cn } from "@arvid/core/lib/utils";',
      "// the arvid-server wire contract",
      "const dir = await documentDir();",
      "export function useRelayConnection(",
    ];
    for (const s of banned) expect(IDENTITY.test(s), `expected "${s}" to be flagged`).toBe(true);
    for (const s of allowed) expect(IDENTITY.test(s), `expected "${s}" to pass`).toBe(false);
  });
});
