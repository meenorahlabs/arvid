// The open build's identity files agree with each other: the inline "open-main"
// capability is the closed main capability with another identifier and the open
// meetings folder, every other capability file is still listed, and the folder
// and the mark match the Rust constants. A static check; nothing is built.
// Run only by vitest.open.config.ts.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { CAPTURE_ROOT, RECORDED_BY } from "@/modules/capture/storage";

const here = (rel: string) => fileURLToPath(new URL(`../../${rel}`, import.meta.url));
const read = (rel: string) => fs.readFileSync(here(rel), "utf8");
const capsDir = here("src-tauri/capabilities");

const listed: unknown[] = JSON.parse(read("tauri.open.conf.json")).app.security.capabilities;
const listedNames = listed.filter((c): c is string => typeof c === "string");
const inline = listed.find((c) => typeof c === "object" && (c as { identifier?: string }).identifier === "open-main") as { identifier: string };

describe("the open build's identity files", () => {
  it("open-main equals default.json except its identifier and the $DOCUMENT root", () => {
    const def = JSON.parse(read("src-tauri/capabilities/default.json"));
    const swap = JSON.parse(JSON.stringify(def).replaceAll("$DOCUMENT/arvid-capture", `$DOCUMENT/${CAPTURE_ROOT}`));
    delete swap.$schema;
    // The one more permission: the main window may remove the folder where an added file is copied, and nothing else.
    const isRemove = (p: unknown) => JSON.stringify(p).includes("remove");
    const permissions = (inline as unknown as { permissions: unknown[] }).permissions;
    expect(permissions.filter(isRemove)).toStrictEqual([{ identifier: "fs:allow-remove", allow: [{ path: `$DOCUMENT/${CAPTURE_ROOT}/adding/**` }] }]);
    expect({ ...inline, permissions: permissions.filter((p) => !isRemove(p)), identifier: "default" }).toEqual({ ...swap, identifier: "default" });
    expect(inline.identifier).toBe("open-main");
  });

  it("every other capability file is listed by name", () => {
    // A capability file added later must be listed here, or the open build silently lacks it.
    const files = fs.readdirSync(capsDir)
      .filter((f) => f.endsWith(".json") && f !== "default.json")
      .map((f) => f.replace(/\.json$/, ""));
    expect(listedNames).toEqual(expect.arrayContaining(files));
    // "default" is the closed build's capability, scoped to its own meetings folder.
    expect(listedNames).not.toContain("default");
  });

  it("the folder and the mark agree with Rust", () => {
    const rs = read("src-tauri/src/identity.rs");
    expect(CAPTURE_ROOT).toBe(/OPEN_MEETINGS_ROOT: &str = "([^"]+)"/.exec(rs)![1]);
    expect(RECORDED_BY).toBe(/OPEN_RECORDED_BY: &str = "([^"]+)"/.exec(rs)![1]);
  });
});
