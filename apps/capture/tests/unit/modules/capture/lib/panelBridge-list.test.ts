// The snapshot carries the latest 3 images and the meeting's count (Ruling 31):
// the panel's tab shows only 3 lines, and "All N images" needs N.
import { describe, expect, it } from "vitest";
import { IMAGE_ROW_LINES, buildSnapshot, type SnapshotInputs } from "@/modules/capture/lib/panelBridge";

const BASE = Date.UTC(2026, 8, 8, 10, 30);
const entry = (i: number) => ({ id: `v${i}`, file: `photo_${i}.png`, takenAt: new Date(BASE + i * 1000), source: "paste" as const, status: "pending" as const });
const inputs = (n: number): SnapshotInputs => ({
  state: "live", sawLive: true, captionsPhase: "live",
  legStatus: { you: true, them: null }, degradedLegs: { you: false, them: false, unattributed: false },
  micMuted: false, dual: false, startedAt: null, name: "Standup", folderSeed: "capture", eventId: "e1",
  source: { text: "", isFinal: true }, history: [], notes: [],
  visuals: Array.from({ length: n }, (_, i) => entry(i + 1)), assistEnabled: false, assists: [],
});

describe("the snapshot's images", () => {
  it("the row's lines are 3", () => {
    expect(IMAGE_ROW_LINES).toBe(3);
  });

  for (const [n, ids] of [[0, []], [2, ["v1", "v2"]], [3, ["v1", "v2", "v3"]], [4, ["v2", "v3", "v4"]], [150, ["v148", "v149", "v150"]]] as const) {
    it(`${n} images: the latest ${ids.length}, newest last, and visualsTotal ${n}`, () => {
      const snap = buildSnapshot(inputs(n), "o");
      expect(snap.visuals.map((v) => v.id)).toEqual(ids);
      expect(snap.visualsTotal).toBe(n);
    });
  }
});
