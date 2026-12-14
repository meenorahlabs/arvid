import { describe, it, expect } from "vitest";
import { parseVtt, dedupeAutoCues, cuesToTranscript } from "@/modules/capture/lib/captions";

// Family 1: clean creator VTT — the live-probed "Me at the zoo" shape.
const CLEAN_VTT = `WEBVTT
Kind: captions
Language: en

00:00:01.200 --> 00:00:03.360
All right, so here we are, in front of the
elephants

00:00:03.500 --> 00:00:05.000
Cool animals.
`;

// Family 2: auto-caption rolling block — settings suffix, inline word-timing
// <c> tags, each line repeated across two overlapping cues.
const ROLLING_VTT = `WEBVTT
Kind: captions
Language: en

00:00:00.000 --> 00:00:02.000 align:start position:0%
all<00:00:00.500><c> right</c><00:00:01.000><c> so</c><00:00:01.500><c> here</c>

00:00:02.000 --> 00:00:04.000 align:start position:0%
all right so here
we<00:00:02.500><c> are</c><00:00:03.000><c> today</c>

00:00:04.000 --> 00:00:06.000 align:start position:0%
we are today
and<00:00:04.500><c> that's</c><00:00:05.000><c> all</c>
`;

// Family 3: plain (no tags) multi-line cue where line 1 duplicates the
// previous cue's last line.
const MULTILINE_DUPE_VTT = `WEBVTT
Kind: captions
Language: en

00:00:00.000 --> 00:00:02.000
intro line
all right so here

00:00:02.000 --> 00:00:04.000
all right so here
we are today
`;

// Family 4: HTML entities.
const ENTITIES_VTT = `WEBVTT
Kind: captions
Language: en

00:00:00.000 --> 00:00:02.000
Fish &amp; chips &#39;n&#39; more&nbsp;stuff
`;

// Family 5: NOTE / STYLE blocks skipped.
const NOTE_STYLE_VTT = `WEBVTT
Kind: captions
Language: en

NOTE
This is a comment block and should be skipped.

STYLE
::cue { color: yellow; }

00:00:00.000 --> 00:00:02.000
Real cue text.
`;

// Family 6: hourless MM:SS.mmm timestamps.
const HOURLESS_VTT = `WEBVTT
Kind: captions
Language: en

01:02.500 --> 01:05.000
Hourless cue.
`;

// Extra dedupe-branch fixtures (spec §B: "equals/extends the previous cue's
// trailing line"), plus a conservative-keep case.
const EXACT_DUP_VTT = `WEBVTT

00:00:00.000 --> 00:00:02.000
hello world

00:00:02.000 --> 00:00:04.000
hello world
`;

const EXTEND_VTT = `WEBVTT

00:00:00.000 --> 00:00:02.000
hello world

00:00:02.000 --> 00:00:04.000
hello world today
`;

const UNRELATED_VTT = `WEBVTT

00:00:00.000 --> 00:00:02.000
completely different

00:00:02.000 --> 00:00:04.000
unrelated content here
`;

describe("parseVtt", () => {
  it("family 1: clean creator VTT — cues + exact transcript output", () => {
    const cues = parseVtt(CLEAN_VTT);
    expect(cues).toHaveLength(2);
    expect(cues[0].startS).toBeCloseTo(1.2, 5);
    expect(cues[0].text).toBe("All right, so here we are, in front of the\nelephants");
    expect(cues[1].startS).toBeCloseTo(3.5, 5);
    expect(cues[1].text).toBe("Cool animals.");
    expect(cuesToTranscript(cues)).toBe(
      "[00:00:01] All right, so here we are, in front of the elephants\n" +
      "[00:00:03] Cool animals.\n"
    );
  });

  it("family 2: strips settings suffix and inline <c> word-timing tags", () => {
    const cues = parseVtt(ROLLING_VTT);
    expect(cues).toEqual([
      { startS: 0, text: "all right so here" },
      { startS: 2, text: "all right so here\nwe are today" },
      { startS: 4, text: "we are today\nand that's all" },
    ]);
  });

  it("family 3: parses plain multi-line cues", () => {
    const cues = parseVtt(MULTILINE_DUPE_VTT);
    expect(cues).toEqual([
      { startS: 0, text: "intro line\nall right so here" },
      { startS: 2, text: "all right so here\nwe are today" },
    ]);
  });

  it("family 4: decodes HTML entities (&amp; &#39; &nbsp;)", () => {
    const cues = parseVtt(ENTITIES_VTT);
    expect(cues).toEqual([{ startS: 0, text: "Fish & chips 'n' more stuff" }]);
  });

  it("family 5: skips NOTE and STYLE blocks", () => {
    const cues = parseVtt(NOTE_STYLE_VTT);
    expect(cues).toEqual([{ startS: 0, text: "Real cue text." }]);
  });

  it("family 6: parses hourless MM:SS.mmm timestamps", () => {
    const cues = parseVtt(HOURLESS_VTT);
    expect(cues).toEqual([{ startS: 62.5, text: "Hourless cue." }]);
  });

  it("never throws on empty or garbage input, returns []", () => {
    expect(parseVtt("")).toEqual([]);
    expect(parseVtt("   \n\n  ")).toEqual([]);
    expect(() => parseVtt("this is not a vtt file at all")).not.toThrow();
    expect(parseVtt("this is not a vtt file at all")).toEqual([]);
  });
});

describe("dedupeAutoCues", () => {
  it("family 2: rolling block — exact output, no word lost", () => {
    const deduped = dedupeAutoCues(parseVtt(ROLLING_VTT));
    expect(deduped).toEqual([
      { startS: 0, text: "all right so here" },
      { startS: 2, text: "we are today" },
      { startS: 4, text: "and that's all" },
    ]);
    const words = deduped.map((c) => c.text).join(" ").split(/\s+/);
    expect(words).toEqual([
      "all", "right", "so", "here", "we", "are", "today", "and", "that's", "all",
    ]);
  });

  it("family 3: multi-line cue with duplicate line 1 — only the new line survives", () => {
    const deduped = dedupeAutoCues(parseVtt(MULTILINE_DUPE_VTT));
    expect(deduped).toEqual([
      { startS: 0, text: "intro line\nall right so here" },
      { startS: 2, text: "we are today" },
    ]);
  });

  it("drops a single-line cue that exactly duplicates the previous trailing line", () => {
    const deduped = dedupeAutoCues(parseVtt(EXACT_DUP_VTT));
    expect(deduped).toEqual([{ startS: 0, text: "hello world" }]);
  });

  it("keeps only the new suffix when a single-line cue extends the previous trailing line", () => {
    const deduped = dedupeAutoCues(parseVtt(EXTEND_VTT));
    expect(deduped).toEqual([
      { startS: 0, text: "hello world" },
      { startS: 2, text: "today" },
    ]);
  });

  it("is conservative: keeps both cues when overlap is unclear", () => {
    const deduped = dedupeAutoCues(parseVtt(UNRELATED_VTT));
    expect(deduped).toEqual([
      { startS: 0, text: "completely different" },
      { startS: 2, text: "unrelated content here" },
    ]);
  });

  it("no-ops on clean creator captions", () => {
    const cues = parseVtt(CLEAN_VTT);
    expect(dedupeAutoCues(cues)).toEqual(cues);
  });
});

describe("cuesToTranscript", () => {
  it("formats [HH:MM:SS] text lines, video-relative offsets", () => {
    expect(cuesToTranscript([{ startS: 0, text: "hi" }])).toBe("[00:00:00] hi\n");
  });

  it("family 6: zero-pads hourless offsets to [00:MM:SS]", () => {
    const cues = parseVtt(HOURLESS_VTT);
    expect(cuesToTranscript(cues)).toBe("[00:01:02] Hourless cue.\n");
  });

  it("formats 3725.5s as [01:02:05]", () => {
    expect(cuesToTranscript([{ startS: 3725.5, text: "x" }])).toBe("[01:02:05] x\n");
  });

  it("returns an empty string for no cues, never throws", () => {
    expect(cuesToTranscript([])).toBe("");
  });
});
