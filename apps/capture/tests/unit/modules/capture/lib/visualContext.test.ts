// The pure half of the visual-context feature (MEE-214 slice 1): file naming,
// the visual.txt line, the whole-file body, and the meeting.json provenance.
// No Tauri, no DOM — the hook (useVisualContext) owns the IO and is tested
// separately.
import { describe, expect, it } from "vitest";
import { formatNoteLine } from "@arvid/core/lib/transcript";
import {
  SETTLE_CAP_MS,
  collapseDescription,
  formatVisualLine,
  imageExtension,
  photoFileName,
  pickImage,
  serializeVisuals,
  visualsProvenance,
  type VisualEntry,
} from "@/modules/capture/lib/visualContext";

const at = (h: number, m: number, s: number) => new Date(2026, 8, 8, h, m, s);

const entry = (over: Partial<VisualEntry> = {}): VisualEntry => ({
  id: "v1",
  file: "photo_01.png",
  takenAt: at(10, 31, 4),
  source: "paste",
  status: "pending",
  ...over,
});

describe("imageExtension / photoFileName", () => {
  it("names the file from the mime: jpeg -> jpg, png -> png; anything else is refused (null)", () => {
    expect(imageExtension("image/jpeg")).toBe("jpg");
    expect(imageExtension("image/png")).toBe("png");
    expect(imageExtension("image/gif")).toBeNull();
    expect(imageExtension("image/webp")).toBeNull();
    expect(imageExtension("text/plain")).toBeNull();
    expect(imageExtension("")).toBeNull();
  });

  it("zero-pads to two digits, a single path segment, the photo_ family", () => {
    expect(photoFileName(1, "jpg")).toBe("photo_01.jpg");
    expect(photoFileName(12, "png")).toBe("photo_12.png");
    // Past 99 the number simply grows — never truncates back into a collision.
    expect(photoFileName(100, "jpg")).toBe("photo_100.jpg");
    expect(photoFileName(7, "png")).not.toContain("/");
  });
});

describe("formatVisualLine", () => {
  it("is the notes.txt line shape, stamped with the CAPTURE moment, file name first", () => {
    const line = formatVisualLine(entry({ status: "described", text: "A bench with a torque wrench." }));
    expect(line).toBe("[10:31:04] photo_01.png: A bench with a torque wrench.\n");
    // Pinned to the shared formatter so the stamp cannot drift from notes.txt.
    expect(line).toBe(formatNoteLine("photo_01.png: A bench with a torque wrench.", at(10, 31, 4)));
  });

  it("collapses a multi-line description to one line — one entry is one line for every consumer", () => {
    const raw = "  First sentence.\n\nSecond sentence.\r\n  Third.  ";
    expect(collapseDescription(raw)).toBe("First sentence. Second sentence. Third.");
    expect(collapseDescription(collapseDescription(raw))).toBe(collapseDescription(raw));   // idempotent
    const line = formatVisualLine(entry({ status: "described", text: raw }));
    expect(line).toBe("[10:31:04] photo_01.png: First sentence. Second sentence. Third.\n");
  });

  it("marks a pending, an unavailable and a failed entry explicitly — the photo is never silently absent", () => {
    expect(formatVisualLine(entry({ status: "pending" })))
      .toBe("[10:31:04] photo_01.png: (description pending)\n");
    expect(formatVisualLine(entry({ status: "failed", failure: "unavailable" })))
      .toBe("[10:31:04] photo_01.png: (no description — unavailable)\n");
    expect(formatVisualLine(entry({ status: "failed", failure: "failed" })))
      .toBe("[10:31:04] photo_01.png: (no description — failed)\n");
  });
});

describe("serializeVisuals", () => {
  it("one line per entry in the order given; '' when there is nothing (the never-empty guard's key)", () => {
    expect(serializeVisuals([])).toBe("");
    const body = serializeVisuals([
      entry({ id: "a", file: "photo_01.png", takenAt: at(10, 31, 4), status: "described", text: "One." }),
      entry({ id: "b", file: "photo_02.jpg", takenAt: at(10, 47, 22), status: "pending" }),
    ]);
    expect(body).toBe(
      "[10:31:04] photo_01.png: One.\n" +
      "[10:47:22] photo_02.jpg: (description pending)\n",
    );
  });
});

describe("visualsProvenance", () => {
  it("projects the machine-readable record for meeting.json: file, ISO takenAt, source, status, failure reason; a known model is not written", () => {
    const took = at(10, 31, 4);
    expect(visualsProvenance([
      entry({ takenAt: took, status: "described", text: "One.", model: "test-model" }),
      entry({ id: "b", file: "photo_02.jpg", takenAt: took, source: "file", status: "failed", failure: "failed" }),
      entry({ id: "c", file: "photo_03.png", takenAt: took, status: "pending" }),
      // "no describer in this build" must stay distinguishable from "the
      // describer errored" in the file that SYNCS (meeting.json).
      entry({ id: "d", file: "photo_04.png", takenAt: took, status: "failed", failure: "unavailable" }),
    ])).toEqual([
      { file: "photo_01.png", takenAt: took.toISOString(), source: "paste", status: "described" },
      { file: "photo_02.jpg", takenAt: took.toISOString(), source: "file", status: "failed", failure: "failed" },
      { file: "photo_03.png", takenAt: took.toISOString(), source: "paste", status: "pending" },
      { file: "photo_04.png", takenAt: took.toISOString(), source: "paste", status: "failed", failure: "unavailable" },
    ]);
  });

  it("never carries the description text — that is visual.txt's, and meeting.json syncs today", () => {
    const [p] = visualsProvenance([entry({ status: "described", text: "Secret bench." })]);
    expect(JSON.stringify(p)).not.toContain("Secret bench.");
  });
});

describe("SETTLE_CAP_MS", () => {
  it("sits inside the Activity's 60 s post-meeting drain", () => {
    expect(SETTLE_CAP_MS).toBeGreaterThan(0);
    expect(SETTLE_CAP_MS).toBeLessThan(60_000);
  });
});

describe("pickImage — what a paste or a picker offers", () => {
  // File carries a `type`; that is all pickImage reads. jsdom's File suffices
  // (the DOM half of the feature is tested where it lives).
  const file = (name: string, type: string) => new File([new Uint8Array([1])], name, { type });

  it("takes the first image this slice accepts, skipping ones it does not", () => {
    const jpg = file("a.jpg", "image/jpeg");
    expect(pickImage([file("t.txt", "text/plain"), file("a.gif", "image/gif"), jpg, file("b.png", "image/png")])).toBe(jpg);
  });

  it("says `unsupported` when images are offered but none is taken — a GIF, a WebP", () => {
    expect(pickImage([file("a.gif", "image/gif")])).toBe("unsupported");
    expect(pickImage([file("t.txt", "text/plain"), file("a.webp", "image/webp")])).toBe("unsupported");
  });

  it("is null for no image at all — a text paste is not ours to touch — and for no list", () => {
    expect(pickImage([])).toBeNull();
    expect(pickImage([file("t.txt", "text/plain")])).toBeNull();
    expect(pickImage(null)).toBeNull();
    expect(pickImage(undefined)).toBeNull();
  });
});
