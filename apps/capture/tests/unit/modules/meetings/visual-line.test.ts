// The rule for one visual.txt line on the meeting page (Ruling 7): `[HH:MM:SS] <name>: <body>` is one block with a
// heading (its time and its name); a line without that head is one block without one. The body is split on " ¶ "
// (with its spaces): one part is one paragraph (a photo), two parts are a naming line and one text line, three or more
// are the naming line, the text read off the screen one line each, and the look as the last part. Parts are kept as
// written; an empty body has no part.
import { describe, expect, it } from "vitest";
import { parseVisualLine } from "@/modules/meetings/lib/visualLine";

describe("a visual.txt line", () => {
  it("a photo: the head's time and name, and one paragraph", () => {
    expect(parseVisualLine("[00:20:00] photo_01.jpg: A whiteboard with three boxes.")).toStrictEqual({
      time: "00:20:00", name: "photo_01.jpg", lead: "A whiteboard with three boxes.", text: [], look: null,
    });
  });

  it("two parts: the naming line and one text line, no look", () => {
    expect(parseVisualLine("[00:35:00] photo_03.png: A slide ¶ Pricing tiers")).toStrictEqual({
      time: "00:35:00", name: "photo_03.png", lead: "A slide", text: ["Pricing tiers"], look: null,
    });
  });

  it("three parts: the naming line, one text line and the look", () => {
    expect(parseVisualLine("[00:31:10] photo_02.png: A spreadsheet of prices ¶ Basic 49 ¶ Two columns, the second in bold.")).toStrictEqual({
      time: "00:31:10", name: "photo_02.png", lead: "A spreadsheet of prices", text: ["Basic 49"], look: "Two columns, the second in bold.",
    });
  });

  it("more parts: every part between the first and the last is a text line, in order", () => {
    expect(parseVisualLine("[01:02:03] photo_12.png: A form ¶ Name ¶ Kari Nordmann ¶ Date ¶ 12 Nov ¶ A grey form on white.")).toStrictEqual({
      time: "01:02:03", name: "photo_12.png", lead: "A form", text: ["Name", "Kari Nordmann", "Date", "12 Nov"], look: "A grey form on white.",
    });
  });

  it("the name ends at the first colon: a colon in the body stays in the body", () => {
    expect(parseVisualLine("[00:40:05] photo_04.jpg: A slide: the road map ¶ Q1: start ¶ Dark text: a timeline.")).toStrictEqual({
      time: "00:40:05", name: "photo_04.jpg", lead: "A slide: the road map", text: ["Q1: start"], look: "Dark text: a timeline.",
    });
  });

  it("an empty body: the heading and no part", () => {
    const empty = { time: "00:41:00", name: "photo_05.jpg", lead: null, text: [], look: null };
    expect(parseVisualLine("[00:41:00] photo_05.jpg: ")).toStrictEqual(empty);
    expect(parseVisualLine("[00:41:00] photo_05.jpg:")).toStrictEqual(empty);
  });

  it("only the break with its spaces splits; the writer's own markers are a body like any other", () => {
    expect(parseVisualLine("[00:42:00] photo_06.jpg: Price¶list ¶not a break")).toStrictEqual({
      time: "00:42:00", name: "photo_06.jpg", lead: "Price¶list ¶not a break", text: [], look: null,
    });
    expect(parseVisualLine("[00:45:00] photo_09.png: A slide  ¶  Plan  Per month ")).toStrictEqual({
      time: "00:45:00", name: "photo_09.png", lead: "A slide ", text: [" Plan  Per month "], look: null,
    });
    expect(parseVisualLine("[00:43:00] photo_07.jpg: (description pending)")).toMatchObject({ lead: "(description pending)", text: [], look: null });
    expect(parseVisualLine("[00:44:00] photo_08.jpg: (no description — failed)")).toMatchObject({ lead: "(no description — failed)" });
  });

  it("a line without the head is one block without a heading, split the same way", () => {
    expect(parseVisualLine("Written by hand ¶ second line")).toStrictEqual({ time: null, name: null, lead: "Written by hand", text: ["second line"], look: null });
    for (const line of ["[0:20:00] photo_01.jpg: x", "[00:20:00]photo_01.jpg: x", "00:20:00 photo_01.jpg: x", "[00:20:00] photo_01.jpg x"]) {
      expect(parseVisualLine(line), line).toStrictEqual({ time: null, name: null, lead: line, text: [], look: null });
    }
  });

  it("an empty line has no part", () => {
    expect(parseVisualLine("")).toStrictEqual({ time: null, name: null, lead: null, text: [], look: null });
  });
});
