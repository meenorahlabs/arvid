// The open build's edition and its meetings folder. The build is told its
// edition at build time (ARVID_EDITION: unset or empty is production Arvid,
// "staging" is Arvid Staging); edition.vite.ts turns it into the folder name,
// vite.open.config.ts bakes that one string into the built code, and the two
// open twins read it, so a build holds only its own edition's folder. The open
// test config bakes production's. Production's names are pinned as literals.
// A static check; nothing is built. Run only by vitest.open.config.ts.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { meetingsRootFor } from "../../edition.vite";
import { CAPTURE_ROOT, EVENTS_DIR } from "@/modules/capture/storage";
import { MEETINGS_ROOT } from "@/modules/meetings/lib/root";

const read = (rel: string) => fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");
const rust = read("src-tauri/src/identity.rs");
const rustName = (name: string) => new RegExp(`${name}: &str = "([^"]+)"`).exec(rust)?.[1];

describe("the open build's edition", () => {
  it("unset or empty is production's folder, staging is Arvid Staging's", () => {
    expect(meetingsRootFor(undefined)).toBe("Arvid");
    expect(meetingsRootFor("")).toBe("Arvid");
    expect(meetingsRootFor("staging")).toBe("Arvid Staging");
  });

  it("any other value stops the build", () => {
    for (const value of ["Staging", "STAGING", " staging", "staging ", "astg", "open", "prod"]) {
      expect(() => meetingsRootFor(value), JSON.stringify(value)).toThrow("ARVID_EDITION must be unset, empty or staging");
    }
  });

  it("each folder is the one Rust names for that build", () => {
    expect(meetingsRootFor(undefined)).toBe(rustName("OPEN_MEETINGS_ROOT"));
    expect(meetingsRootFor("staging")).toBe(rustName("STAGING_MEETINGS_ROOT"));
  });

  it("the twins take the folder from the build's one constant, and the open tests bake production's", () => {
    expect(CAPTURE_ROOT).toBe("Arvid");
    expect(EVENTS_DIR).toBe("Arvid/events");
    expect(MEETINGS_ROOT).toBe("Arvid");
    expect(read("src/modules/capture/storage.open.ts")).toMatch(/^export const CAPTURE_ROOT\b[^=\n]*= __ARVID_MEETINGS_ROOT__;$/m);
    expect(read("src/modules/meetings/lib/root.open.ts")).toMatch(/^export const MEETINGS_ROOT\b[^=\n]*= __ARVID_MEETINGS_ROOT__;$/m);
  });

  it("only the open configs set the folder, the build from the edition and the tests to production's", () => {
    expect(read("vite.open.config.ts")).toContain("__ARVID_MEETINGS_ROOT__: JSON.stringify(meetingsRootFor(process.env.ARVID_EDITION))");
    expect(read("vitest.open.config.ts")).toContain('__ARVID_MEETINGS_ROOT__: JSON.stringify("Arvid")');
    for (const full of ["vite.config.ts", "vitest.config.ts"]) {
      expect(read(full), full).not.toMatch(/ARVID_EDITION|__ARVID_MEETINGS_ROOT__/);
    }
  });

  it("production's app id, product name, window title and program stay as they are", () => {
    const open = JSON.parse(read("tauri.open.conf.json"));
    const base = JSON.parse(read("src-tauri/tauri.conf.json"));
    expect(open.identifier).toBe("com.meenorah.arvid.open");
    expect(base.identifier).toBe("com.meenorah.arvid.capture");
    expect(base.productName).toBe("Arvid");
    expect(base.app.windows.map((w: { title: string }) => w.title)).toEqual(["Arvid"]);
    expect(open).not.toHaveProperty("mainBinaryName");
    expect(base).not.toHaveProperty("mainBinaryName");
    expect(open).not.toHaveProperty("productName");
  });
});
