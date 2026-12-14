// A screenshot's record (Rulings 10 and 14). The entry keeps the reading's
// line breaks; visual.txt holds it on its one line with " ¶ " for each break
// (the Nexus exporter reads one stamped line per image); the meeting.json
// projection carries `kind` and `source: "screen"`, typed in apps/capture only
// and passed through core's writer unchanged. A photo's line and record are
// exactly today's.
import { describe, expect, it } from "vitest";
import {
  READING_BREAK, formatVisualLine, readingText, serializeVisuals, visualsProvenance, type VisualEntry,
} from "@/modules/capture/lib/visualContext";
import { metadataToJson, type MeetingVisual } from "@/lib/meeting-metadata";

const AT = new Date(2026, 8, 8, 10, 42, 13);
const READING = "A spreadsheet of Q3 prices by product.\nProduct | Q3 | Q4\nBasic | 420 | 450";
const shot = (over: Partial<VisualEntry> = {}): VisualEntry => ({
  id: "s", file: "photo_03.png", takenAt: AT, source: "screen", kind: "screenshot", status: "described", text: READING, ...over,
});
const photo = (over: Partial<VisualEntry> = {}): VisualEntry => ({
  id: "p", file: "photo_01.jpg", takenAt: AT, source: "camera", status: "described", text: "A whiteboard.", ...over,
});

describe("visual.txt: a screenshot stays on its one line", () => {
  it("writes each line break of the reading as ' ¶ ' (Ruling 14's example, byte for byte)", () => {
    expect(formatVisualLine(shot())).toBe(
      "[10:42:13] photo_03.png: A spreadsheet of Q3 prices by product. ¶ Product | Q3 | Q4 ¶ Basic | 420 | 450\n",
    );
  });

  it("one ' ¶ ' per break whatever the line endings and blank lines; each line trimmed", () => {
    const line = formatVisualLine(shot({ text: "  A slide. \r\n\r\nTitle | Owner\r\n\n  Q3 plan | Ann  \n" }));
    expect(line).toBe("[10:42:13] photo_03.png: A slide. ¶ Title | Owner ¶ Q3 plan | Ann\n");
    expect(line.split("\n")).toEqual([line.slice(0, -1), ""]);
  });

  it("the break marker is exactly ' ¶ '", () => {
    expect(READING_BREAK).toBe(" ¶ ");
  });

  it("a pending or failed screenshot has a photo's markers", () => {
    expect(formatVisualLine(shot({ status: "pending", text: undefined }))).toBe("[10:42:13] photo_03.png: (description pending)\n");
    expect(formatVisualLine(shot({ status: "failed", failure: "failed", text: undefined }))).toBe("[10:42:13] photo_03.png: (no description — failed)\n");
  });

  it("a photo whose description has line breaks is still collapsed to spaces, as today", () => {
    expect(formatVisualLine(photo({ text: "A whiteboard.\nThree boxes." }))).toBe("[10:42:13] photo_01.jpg: A whiteboard. Three boxes.\n");
  });

  it("photos and screenshots in one file: one line each, in capture order", () => {
    expect(serializeVisuals([photo(), shot()]).split("\n")).toEqual([
      "[10:42:13] photo_01.jpg: A whiteboard.",
      "[10:42:13] photo_03.png: A spreadsheet of Q3 prices by product. ¶ Product | Q3 | Q4 ¶ Basic | 420 | 450",
      "",
    ]);
  });
});

describe("readingText: the entry's form of a reading", () => {
  it("trims each line, drops blank lines and joins the rest with \\n", () => {
    expect(readingText("  A slide. \r\n\r\nTitle | Owner\r\n\n  Q3 plan | Ann  \n")).toBe("A slide.\nTitle | Owner\nQ3 plan | Ann");
  });

  it("is idempotent, and empty for whitespace only", () => {
    expect(readingText(readingText(READING))).toBe(READING);
    expect(readingText(" \n\t\r\n ")).toBe("");
  });
});

describe("meeting.json: the record of a screenshot", () => {
  it("carries source 'screen' and kind 'screenshot', and never the text", () => {
    expect(visualsProvenance([shot({ model: "vision-test" })])).toEqual([
      { file: "photo_03.png", takenAt: AT.toISOString(), source: "screen", status: "described", kind: "screenshot" },
    ]);
  });

  it("a photo's record is exactly today's: no kind key", () => {
    const [rec] = visualsProvenance([photo({ model: "vision-test" })]);
    expect(rec).toEqual({ file: "photo_01.jpg", takenAt: AT.toISOString(), source: "camera", status: "described" });
    expect("kind" in rec).toBe(false);
  });

  it("core's writer passes both fields through to the file unchanged", () => {
    const visuals = visualsProvenance([photo(), shot()]) as unknown as MeetingVisual[];
    const json = JSON.parse(metadataToJson({ startedAt: AT.toISOString(), visuals }));
    expect(json.visuals[1]).toEqual({ file: "photo_03.png", takenAt: AT.toISOString(), source: "screen", status: "described", kind: "screenshot" });
    expect("kind" in json.visuals[0]).toBe(false);
  });
});
