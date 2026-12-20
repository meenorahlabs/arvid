// The plugin's page and name for this build (src/components/blocks/plugin-page.ts and its open twin): production's
// page https://arvid.help/plugin and the name "Arvid" under both test configs (the base config resolves the closed file,
// the open config the twin with production's define); the closed file holds nothing of Staging (it is absent from the
// open copy, so that case is skipped there). The Meetings module opens the page through its own opener file
// (lib/folder.ts): openUrl with this page, never a throw, one fixed log line without the address; Arvid wires it.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
const opener = vi.hoisted(() => ({ openUrl: vi.fn(async (_url: string) => {}), openPath: vi.fn(async (_path: string) => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => opener);
import { PLUGIN } from "@/components/blocks/plugin-page";
import { openPluginPage } from "@/modules/meetings/lib/folder";

const src = (rel: string) => resolve(dirname(fileURLToPath(import.meta.url)), "../../../src", rel);
const CLOSED = src("components/blocks/plugin-page.ts");
afterEach(() => {
  opener.openUrl.mockReset().mockResolvedValue(undefined);
  vi.restoreAllMocks();
});

describe("the plugin's page and name", () => {
  it("are production's under the test configs, with no marketplace name", () => {
    expect({ ...PLUGIN }).toStrictEqual({ page: "https://arvid.help/plugin", name: "Arvid", marketplace: "" });
  });

  it.skipIf(!fs.existsSync(CLOSED))("the closed build's file holds production's values only, nothing of Staging", () => {
    const text = fs.readFileSync(CLOSED, "utf8");
    expect(text).toContain('page: "https://arvid.help/plugin"');
    expect(text).toContain('name: "Arvid"');
    expect(text).toContain('marketplace: ""');
    expect(text).not.toMatch(/staging|__ARVID_PLUGIN__|ARVID_PLUGIN_OWNER/i);
  });
});

describe("the Meetings module opens the plugin page", () => {
  it("with openUrl and this build's page, once", async () => {
    await openPluginPage();
    expect(opener.openUrl.mock.calls).toStrictEqual([["https://arvid.help/plugin"]]);
    expect(opener.openPath).not.toHaveBeenCalled();
  });

  it("a failed open never throws, and logs one fixed line without the address", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    opener.openUrl.mockRejectedValueOnce(new Error("no opener for https://arvid.help/plugin"));
    await expect(openPluginPage()).resolves.toBeUndefined();
    expect(warn.mock.calls).toStrictEqual([["meetings: open plugin page failed"]]);
  });

  it("Arvid's Meetings screen is given it", () => {
    expect(fs.readFileSync(src("modules/meetings/views/MeetingsView.tsx"), "utf8")).toContain("openPluginPage={() => void openPluginPage()}");
  });
});
