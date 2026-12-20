// The open build's plugin per edition. edition.vite.ts's pluginFor turns the build's ARVID_EDITION and the release's
// ARVID_PLUGIN_OWNER into the plugin's page, name and marketplace name: an unset or empty edition is production's
// (https://arvid.help/plugin, "Arvid", <owner>/arvid-plugin), "staging" is Arvid Staging's
// (https://staging.arvid.help/plugin, "Arvid Staging", <owner>/arvid-plugin-staging), anything else stops the build;
// an unset or empty owner gives no marketplace name. The repository's name comes from the edition, so production's can
// never be Staging's. vite.open.config.ts bakes the one answer into the built code as __ARVID_PLUGIN__ and the open
// twin reads it; the open test config bakes production's with no marketplace name. The owner here is made up. A static
// check; nothing is built. Run only by vitest.open.config.ts.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { pluginFor } from "../../edition.vite";
import { PLUGIN } from "@/components/blocks/plugin-page";

const read = (rel: string) => fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../..", rel), "utf8");
const PRODUCTION = { page: "https://arvid.help/plugin", name: "Arvid" };
const STAGING = { page: "https://staging.arvid.help/plugin", name: "Arvid Staging" };

describe("the open build's plugin", () => {
  it("an unset or empty edition is production's, staging is Arvid Staging's, each with the owner's repository", () => {
    expect(pluginFor(undefined, "example")).toStrictEqual({ ...PRODUCTION, marketplace: "example/arvid-plugin" });
    expect(pluginFor("", "example")).toStrictEqual({ ...PRODUCTION, marketplace: "example/arvid-plugin" });
    expect(pluginFor("staging", "example")).toStrictEqual({ ...STAGING, marketplace: "example/arvid-plugin-staging" });
  });

  it("an unset or empty owner gives no marketplace name, in either edition", () => {
    for (const owner of [undefined, ""]) {
      expect(pluginFor(undefined, owner), JSON.stringify(owner)).toStrictEqual({ ...PRODUCTION, marketplace: "" });
      expect(pluginFor("staging", owner), JSON.stringify(owner)).toStrictEqual({ ...STAGING, marketplace: "" });
    }
  });

  it("production's answer never holds staging, whatever the owner", () => {
    for (const owner of [undefined, "", "example", "acme"]) {
      for (const edition of [undefined, ""]) {
        expect(JSON.stringify(pluginFor(edition, owner)), `${JSON.stringify(edition)} ${JSON.stringify(owner)}`).not.toMatch(/staging/i);
      }
    }
  });

  it("any other edition stops the build", () => {
    for (const value of ["Staging", "STAGING", " staging", "staging ", "astg", "open", "prod", "production"]) {
      expect(() => pluginFor(value, "example"), JSON.stringify(value)).toThrow("ARVID_EDITION must be unset, empty or staging");
    }
  });

  it("Staging's name is the app's own product name, as Rust names it", () => {
    expect(/STAGING_APP_NAME: &str = "([^"]+)"/.exec(read("src-tauri/src/identity.rs"))?.[1]).toBe(STAGING.name);
  });

  it("the twin takes the plugin from the build's one constant, and the open tests bake production's with no marketplace name", () => {
    expect({ ...PLUGIN }).toStrictEqual({ ...PRODUCTION, marketplace: "" });
    expect(read("src/components/blocks/plugin-page.open.ts")).toMatch(/^export const PLUGIN\b[^=\n]*= __ARVID_PLUGIN__;$/m);
    expect(read("src/vite-env.d.ts")).toContain("declare const __ARVID_PLUGIN__: { page: string; name: string; marketplace: string };");
  });

  it("only the open configs set it: the build from the edition and the owner, the tests to production's", () => {
    expect(read("vite.open.config.ts")).toContain("__ARVID_PLUGIN__: JSON.stringify(pluginFor(process.env.ARVID_EDITION, process.env.ARVID_PLUGIN_OWNER))");
    expect(read("vitest.open.config.ts")).toContain('__ARVID_PLUGIN__: JSON.stringify({ page: "https://arvid.help/plugin", name: "Arvid", marketplace: "" })');
    expect(read("vitest.open.config.ts")).not.toMatch(/ARVID_PLUGIN_OWNER/);
    for (const full of ["vite.config.ts", "vitest.config.ts"]) expect(read(full), full).not.toMatch(/__ARVID_PLUGIN__|ARVID_PLUGIN_OWNER/);
  });
});
