// "Open System Settings" needs opener addresses beyond the opener's default,
// which allows only mailto:, tel:, http:// and https:// (tauri-plugin-opener's
// allow-default-urls). Both builds' main capabilities name exactly the Screen
// Recording pane's address (the screenshot's, and Home's call-audio line's) and
// the Microphone pane's (Home's checklist), and nothing wider; no other window
// gains one.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SCREEN_SETTINGS_URL } from "@/modules/capture/lib/screenshot";
import { CALL_AUDIO_SETTINGS_URL, MIC_SETTINGS_URL } from "@/shell/permissions/usePermissions";

const ALLOWED = [{ url: SCREEN_SETTINGS_URL }, { url: MIC_SETTINGS_URL }];

const read = (rel: string) => JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8"));
type Perm = string | { identifier: string; allow?: unknown[] };
const openUrls = (perms: Perm[]) =>
  perms.filter((p): p is { identifier: string; allow?: unknown[] } => typeof p === "object" && p.identifier === "opener:allow-open-url")
    .flatMap((p) => p.allow ?? []);

describe("the System Settings addresses", () => {
  it("Home's call-audio line opens the Screen Recording pane, the screenshot's own address", () => {
    expect(CALL_AUDIO_SETTINGS_URL).toBe(SCREEN_SETTINGS_URL);
  });

  it("the team build's main capability (capabilities/default.json) names exactly the two", () => {
    expect(openUrls(read("../../../src-tauri/capabilities/default.json").permissions)).toEqual(ALLOWED);
  });

  it("the open build's main capability (tauri.open.conf.json, open-main) names exactly the two", () => {
    const conf = read("../../../tauri.open.conf.json");
    const main = conf.app.security.capabilities.find((c: unknown) => typeof c === "object" && (c as { identifier?: string }).identifier === "open-main");
    expect(openUrls(main.permissions)).toEqual(ALLOWED);
  });

  it("the panel and the detect card gain no opener address", () => {
    for (const f of ["panel.json", "detect.json"]) {
      expect(openUrls(read(`../../../src-tauri/capabilities/${f}`).permissions), f).toEqual([]);
    }
  });
});
