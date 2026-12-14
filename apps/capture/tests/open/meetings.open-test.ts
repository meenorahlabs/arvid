// The open build's Meetings screen opens folders under Documents/Arvid, the open build's meetings folder (its place in
// the open sidebar is pinned in build.open-test.tsx). Run only by vitest.open.config.ts, where lib/root resolves to
// root.open.ts; the full build's "arvid-capture" is pinned by meetings-module.test.ts through Capture's own root.
import { describe, expect, it } from "vitest";
import { MEETINGS_ROOT } from "@/modules/meetings/lib/root";
import { meetingFolderPath } from "@/modules/meetings/lib/folder";

describe("the open build's meetings folder", () => {
  it("is Documents/Arvid", () => {
    expect(MEETINGS_ROOT).toBe("Arvid");
    expect(meetingFolderPath("/Users/ann/Documents", "weekly-with-acme_2026-11-03_130000")).toBe("/Users/ann/Documents/Arvid/events/weekly-with-acme_2026-11-03_130000");
  });
});
