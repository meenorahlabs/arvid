// The one place Arvid's window may delete from is the folder where an added file is copied before it becomes a
// meeting. A static check of the open and the staging config, and of the team build, which deletes nothing. Run only by
// vitest.open.config.ts.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

type Permission = string | { identifier: string; allow?: Array<{ path?: string }> };
const json = (rel: string) => JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8"));
const inline = (rel: string): Permission[] =>
  json(rel).app.security.capabilities.find((c: unknown) => typeof c === "object" && (c as { identifier?: string }).identifier === "open-main").permissions;
const removing = (all: Permission[]) => all.filter((p) => JSON.stringify(p).includes("remove"));

describe("what the main window may delete", () => {
  it("is the adding folder and nothing else", () => {
    for (const [conf, root] of [["tauri.open.conf.json", "Arvid"], ["tauri.staging.conf.json", "Arvid Staging"]]) {
      expect(removing(inline(conf)), conf).toStrictEqual([{ identifier: "fs:allow-remove", allow: [{ path: `$DOCUMENT/${root}/adding/**` }] }]);
    }
    expect(removing(json("src-tauri/capabilities/default.json").permissions)).toEqual([]);
  });
});
