// Arvid Staging's Tauri config, merged after tauri.open.conf.json for the
// staging edition only. Tauri merges each --config file as a JSON merge patch:
// objects merge and arrays are replaced whole, so the window and the
// capability list are given whole. They must be production's with only the
// title, the window's timers line and the meetings folder changed, the names
// must be the ones Rust uses, and nothing else (an updater address, a version)
// may be in the file. The timers line (`backgroundThrottling`) follows the
// edition's assistant notes switch: tests/unit/shell/running-meeting.test.ts.
// A static check; nothing is built. Run only by vitest.open.config.ts.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { meetingsRootFor } from "../../edition.vite";

const at = (rel: string) => fileURLToPath(new URL(`../../${rel}`, import.meta.url));
const read = (rel: string) => fs.readFileSync(at(rel), "utf8");
const staging = JSON.parse(read("tauri.staging.conf.json"));
const open = JSON.parse(read("tauri.open.conf.json"));
const base = JSON.parse(read("src-tauri/tauri.conf.json"));
const rust = read("src-tauri/src/identity.rs");
const rustName = (name: string) => new RegExp(`${name}: &str = "([^"]+)"`).exec(rust)?.[1];
const keys = (o: object) => Object.keys(o).sort();

describe("Arvid Staging's Tauri config", () => {
  it("has exactly the parts it needs and nothing else", () => {
    expect(keys(staging)).toEqual(["app", "bundle", "identifier", "mainBinaryName", "plugins", "productName"]);
    expect(staging.plugins).toEqual({ "deep-link": { desktop: { schemes: ["arvid-staging"] } } });
    expect(keys(staging.app)).toEqual(["security", "windows"]);
    expect(keys(staging.app.security)).toEqual(["capabilities"]);
    expect(keys(staging.bundle)).toEqual(["icon"]);
  });

  it("names the app as Rust does, apart from production", () => {
    expect(staging.identifier).toBe("com.meenorah.arvid.staging");
    expect(staging.identifier).toBe(rustName("STAGING_APP_ID"));
    expect(staging.productName).toBe("Arvid Staging");
    expect(staging.productName).toBe(rustName("STAGING_APP_NAME"));
    expect(staging.mainBinaryName).toBe("arvid-staging");
    expect(staging.identifier).not.toBe(open.identifier);
    expect(staging.productName).not.toBe(base.productName);
  });

  it("has production's window with only the title and the timers line changed; the open build's lets the page take dropped files", () => {
    expect(base.app.windows).toHaveLength(1);
    expect(base.app.windows[0]).not.toHaveProperty("dragDropEnabled");
    expect(open.app.windows).toEqual([{ ...base.app.windows[0], dragDropEnabled: false }]);
    expect(staging.app.windows).toEqual([{ ...open.app.windows[0], title: "Arvid Staging", backgroundThrottling: "disabled" }]);
  });

  it("has the open build's capabilities with only the meetings folder changed", () => {
    const folder = meetingsRootFor("staging");
    const openText = JSON.stringify(open.app.security.capabilities);
    const stagingText = JSON.stringify(staging.app.security.capabilities);
    expect(openText).toContain('"$DOCUMENT/Arvid"');
    expect(openText).toContain('"$DOCUMENT/Arvid/**"');
    expect(stagingText).toBe(openText.replaceAll('"$DOCUMENT/Arvid', () => `"$DOCUMENT/${folder}`));
    expect(stagingText).toContain(`"$DOCUMENT/${folder}"`);
    expect(stagingText).toContain(`"$DOCUMENT/${folder}/**"`);
    expect(stagingText).not.toMatch(/\$DOCUMENT\/Arvid(?! Staging)/);
  });

  it("uses its own icons, one for each of production's, and every file exists", () => {
    const icons: string[] = staging.bundle.icon;
    expect(icons).toEqual(base.bundle.icon.map((i: string) => i.replace(/^icons\//, "icons-staging/")));
    for (const i of icons) expect(fs.existsSync(at(`src-tauri/${i}`)), i).toBe(true);
  });
});
