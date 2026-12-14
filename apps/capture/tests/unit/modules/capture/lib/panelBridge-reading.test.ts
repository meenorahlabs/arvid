// The snapshot tells the panel whether this build reads screenshots (the
// pipeline seam's SCREENSHOTS_READ, which main passes in), so the panel's
// Images tab says "reading…" or "describing…" as the main window does.
import { describe, expect, it } from "vitest";
import { buildSnapshot, type SnapshotInputs } from "@/modules/capture/lib/panelBridge";

const inputs = (over: Partial<SnapshotInputs> = {}): SnapshotInputs => ({
  state: "live", sawLive: true, captionsPhase: "live",
  legStatus: { you: true, them: null }, degradedLegs: { you: false, them: false, unattributed: false },
  micMuted: false, dual: false, startedAt: null, name: "Standup", folderSeed: "capture", eventId: "e1",
  source: { text: "", isFinal: true }, history: [], notes: [], visuals: [], assistEnabled: false, assists: [], ...over,
});

describe("buildSnapshot screenshotsRead", () => {
  it("carries main's word", () => {
    expect(buildSnapshot(inputs({ screenshotsRead: true }), "o").screenshotsRead).toBe(true);
    expect(buildSnapshot(inputs({ screenshotsRead: false }), "o").screenshotsRead).toBe(false);
  });
  it("is false when main says nothing", () => {
    expect(buildSnapshot(inputs(), "o").screenshotsRead).toBe(false);
  });
});
