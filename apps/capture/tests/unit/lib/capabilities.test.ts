// Regression guard for the Tauri fs capability manifest. Capabilities fail
// SILENTLY at runtime (no error, the operation is just forbidden — see
// ARCHITECTURE.md), and no unit test exercises the real fs layer, so a
// missing permission ships invisibly. This test pins every fs permission the
// capture app's code paths actually use, each scoped to a module's own
// $DOCUMENT/<storage.root> tree. Bit us in 0.0.25: meeting sync needed
// fs:allow-read-file (hashing files for upload), which was never granted on
// main — every sync failed with "forbidden path" (MEE-46).
//
// The scopes are derived from the module registry (spec §4.2 rule 4): every
// `$DOCUMENT` scope in default.json must belong to a root some module declares,
// and every declared root must be granted each permission below. Nobody edits
// default.json by hand without also editing a module manifest.
import { describe, expect, it } from "vitest";
import { MODULES } from "@/shell/registry";
import { mainCapability } from "../../helpers/mainCapability";

// permission identifier -> why the app needs it
const REQUIRED_FS: Record<string, string> = {
  "fs:allow-mkdir": "create event folders (save hooks)",
  "fs:allow-read-dir": "meeting sync: list events + folder contents",
  "fs:allow-read-file": "meeting sync: read bytes to hash + upload",
  "fs:allow-write-text-file": "transcript/notes/meeting.json/sync.json writers",
  "fs:allow-write-file": "mp3 audio recorder (binary append)",
};

const ROOTS = MODULES.flatMap((m) => (m.storage ? [m.storage.root] : []));

describe("capture fs capabilities", () => {
  const cap = mainCapability();
  const entries = (cap.permissions as unknown[]).filter(
    (p): p is { identifier: string; allow?: { path: string }[] } =>
      typeof p === "object" && p !== null && "identifier" in p,
  );

  it("at least one module declares a storage root (otherwise the checks below are vacuous)", () => {
    expect(ROOTS.length).toBeGreaterThanOrEqual(1);
  });

  for (const [identifier, why] of Object.entries(REQUIRED_FS)) {
    it(`grants ${identifier} on every module root (${why})`, () => {
      const entry = entries.find((p) => p.identifier === identifier);
      expect(entry, `${identifier} missing from capabilities/default.json`).toBeTruthy();
      const paths = (entry!.allow ?? []).map((a) => a.path);
      for (const root of ROOTS) {
        const scope = `$DOCUMENT/${root}/**`;
        expect(paths, `${identifier} not scoped to ${scope}`).toContain(scope);
      }
    });
  }

  it("never grants a $DOCUMENT scope that no module declares", () => {
    for (const p of entries) {
      for (const a of p.allow ?? []) {
        if (typeof a.path === "string" && a.path.startsWith("$DOCUMENT")) {
          const owned = ROOTS.some(
            (root) => a.path === `$DOCUMENT/${root}` || a.path.startsWith(`$DOCUMENT/${root}/`),
          );
          expect(owned, `${p.identifier}: ${a.path}`).toBe(true);
        }
      }
    }
  });
});
