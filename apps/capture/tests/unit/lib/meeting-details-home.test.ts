// Where the meeting details live. What meeting.json holds is Arvid's alone: its serializer is in the app's src/lib/
// (Capture and Arvid Help both write it) and its writer hook in the Capture module. Neither may sit in the shared
// engine, packages/core, because any change there also releases Arvid Live. The old import paths are built by joining
// two strings, so this file does not find itself.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../../../../", import.meta.url));
const OLD = ["@arvid/core/" + "lib/meeting-metadata", "@arvid/core/" + "hooks/useMeetingMetadataSave"];
const SCANNED = ["apps/capture/src", "apps/capture/tests", "apps/broadcaster/src", "apps/broadcaster/tests", "packages/core/src"];

function files(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : files(p);
    return /\.(ts|tsx|mts|js|mjs)$/.test(e.name) ? [p] : [];
  });
}

describe("where the meeting details live", () => {
  it("the serializer and its writer hook are Arvid's own files, and gone from the shared engine", () => {
    for (const rel of ["apps/capture/src/lib/meeting-metadata.ts", "apps/capture/src/modules/capture/hooks/useMeetingMetadataSave.ts"]) {
      expect(fs.existsSync(path.join(REPO, rel)), rel).toBe(true);
    }
    for (const rel of ["packages/core/src/lib/meeting-metadata.ts", "packages/core/src/hooks/useMeetingMetadataSave.ts"]) {
      expect(fs.existsSync(path.join(REPO, rel)), rel).toBe(false);
    }
  });

  it("no file imports them from the shared engine", () => {
    const all = SCANNED.flatMap((d) => files(path.join(REPO, d)));
    expect(all.length).toBeGreaterThan(100);
    const hits = all
      .filter((f) => { const text = fs.readFileSync(f, "utf8"); return OLD.some((o) => text.includes(o)); })
      .map((f) => path.relative(REPO, f));
    expect(hits).toEqual([]);
  });
});
