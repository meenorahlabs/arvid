// The open build's pipeline seam opens Settings on Account when a meeting cannot start (no sign-in or setup files):
// "Not connected. Open Settings", the sync line's button and Upload's "Settings ⌘," all land there. Run only by
// vitest.open.config.ts, where the seam resolves to pipelineSeam.open.ts. The team build's Advanced is pinned in the
// closed pipelineSeam.test.ts.
import { describe, expect, it } from "vitest";
import * as seam from "@/modules/capture/activity/pipelineSeam";

describe("the open seam and Settings", () => {
  it("SETTINGS_SECTION is account", () => {
    expect((seam as Record<string, unknown>).SETTINGS_SECTION).toBe("account");
  });
});
