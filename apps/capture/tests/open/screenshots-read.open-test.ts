// The open build's pipeline seam says screenshots are read: an account meeting's
// server and own-cloud Arvid Open both use the extract prompt, so a waiting
// screenshot says "Reading…". Run only by vitest.open.config.ts, where the seam
// resolves to pipelineSeam.open.ts. The team build's `false` is pinned in the
// closed pipelineSeam.test.ts.
import { describe, expect, it } from "vitest";
import * as seam from "@/modules/capture/activity/pipelineSeam";

describe("the open seam and screenshots", () => {
  it("SCREENSHOTS_READ is true", () => {
    expect((seam as Record<string, unknown>).SCREENSHOTS_READ).toBe(true);
  });
});
