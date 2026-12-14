// The open build's plugin page and name per edition. edition.vite.ts's pluginFor turns the build's ARVID_EDITION into
// the pair: unset or empty is production's (https://arvid.help/plugin, "Arvid"), "staging" is Arvid Staging's
// (https://staging.arvid.help/plugin, "Arvid Staging"), anything else stops the build. vite.open.config.ts bakes the one
// pair into the built code as __ARVID_PLUGIN__ and the open twin reads it, so a build holds only its own edition's page
// and name; the open test config bakes production's. A static check; nothing is built. Run only by
// vitest.open.config.ts.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { pluginFor } from "../../edition.vite";
import { PLUGIN } from "@/components/blocks/plugin-page";

const read = (rel: string) => fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../..", rel), "utf8");
const PRODUCTION = { page: "https://arvid.help/plugin", name: "Arvid" };
const STAGING = { page: "https://staging.arvid.help/plugin", name: "Arvid Staging" };

describe("the open build's plugin page and name", () => {
  it("unset or empty is production's, staging is Arvid Staging's", () => {
    expect(pluginFor(undefined)).toStrictEqual(PRODUCTION);
    expect(pluginFor("")).toStrictEqual(PRODUCTION);
    expect(pluginFor("staging")).toStrictEqual(STAGING);
  });

  it("any other value stops the build", () => {
    for (const value of ["Staging", "STAGING", " staging", "staging ", "astg", "open", "prod", "production"]) {
      expect(() => pluginFor(value), JSON.stringify(value)).toThrow("ARVID_EDITION must be unset, empty or staging");
    }
  });

  it("Staging's name is the app's own product name, as Rust names it", () => {
    expect(/STAGING_APP_NAME: &str = "([^"]+)"/.exec(read("src-tauri/src/identity.rs"))?.[1]).toBe(STAGING.name);
  });

  it("the twin takes the pair from the build's one constant, and the open tests bake production's", () => {
    expect({ ...PLUGIN }).toStrictEqual(PRODUCTION);
    expect(read("src/components/blocks/plugin-page.open.ts")).toMatch(/^export const PLUGIN\b[^=\n]*= __ARVID_PLUGIN__;$/m);
  });

  it("only the open configs set it, the build from the edition and the tests to production's", () => {
    expect(read("vite.open.config.ts")).toContain("__ARVID_PLUGIN__: JSON.stringify(pluginFor(process.env.ARVID_EDITION))");
    expect(read("vitest.open.config.ts")).toContain('__ARVID_PLUGIN__: JSON.stringify({ page: "https://arvid.help/plugin", name: "Arvid" })');
    for (const full of ["vite.config.ts", "vitest.config.ts"]) expect(read(full), full).not.toMatch(/__ARVID_PLUGIN__/);
  });
});
