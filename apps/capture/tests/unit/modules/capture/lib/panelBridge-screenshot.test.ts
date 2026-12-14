// The panel's wire and a screenshot: the snapshot carries a screenshot's kind
// and its source "screen" so the panel can show it as one; the panel never
// SENDS one (a screenshot is taken by main, after the panel's
// `panel:screenshot` ask), so decodeVisual still takes only paste and file.
import { describe, expect, it } from "vitest";
import { decodeVisual, encodeVisual, visualsOf } from "@/modules/capture/lib/panelBridge";

const AT = new Date(2026, 8, 8, 10, 42, 13);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

describe("visualsOf and a screenshot", () => {
  it("carries kind 'screenshot' and source 'screen'; a photo gets no kind key", () => {
    const out = visualsOf([
      { id: "s", file: "photo_02.png", takenAt: AT, source: "screen", kind: "screenshot", status: "described", text: "A slide.\nQ3 | 420" },
      { id: "p", file: "photo_01.jpg", takenAt: AT, source: "camera", status: "pending" },
    ]);
    expect(out[0]).toEqual({ id: "s", file: "photo_02.png", at: AT.toISOString(), source: "screen", status: "described", text: "A slide.\nQ3 | 420", kind: "screenshot" });
    expect("kind" in out[1]).toBe(false);
  });
});

describe("decodeVisual still refuses what the panel may not send", () => {
  for (const source of ["screen", "camera"] as const) {
    it(`a payload with source '${source}' is refused as a shape`, () => {
      const p = { ...encodeVisual({ id: "x", bytes: PNG, mime: "image/png", source: "paste" }), source };
      expect(decodeVisual(p)).toMatchObject({ ok: false, reason: "shape", id: "x" });
    });
  }
});
