// Own-cloud Google's answer for a photo also says which way was up in each look
// and which look's text was kept. The photo's "ok" trace line writes the two
// facts, and only in the form Rust gives them: fixed words and a number from 1
// to 3. Anything else leaves the line as it is without them, so no text can
// reach the log this way.
import { describe, expect, it } from "vitest";
import { makeDescribeImage } from "@/modules/capture/activity/direct/describe";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const TEXT = "A light meter shows 1286.9.";
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const PHOTO = { bytes: new Uint8Array([9]), mime: "image/jpeg", takenAt: new Date("2026-01-01T10:00:00Z") };
const TODAY = { at: "ok", takenAt: "2026-01-01T10:00:00.000Z", bytes: 1, wireBytes: 3, reencoded: false, tail: 1 };

async function run(answer: Record<string, unknown>) {
  const traces: Array<Record<string, unknown>> = [];
  const describeImage = makeDescribeImage({
    baseUrl: "", token: "", lang: "en",
    context: () => ({ history: [{ kind: "source", text: "the second meter" }] }),
    onTrace: (_type, data) => traces.push(data),
    encode: async () => wire,
    invoke: async () => answer,
  });
  const out = await describeImage(PHOTO);
  expect(traces).toHaveLength(1);
  return { out, line: traces[0] };
}

describe("which way was up, in the photo's trace line", () => {
  it("writes the two facts after today's keys and hands on the text alone", async () => {
    const { out, line } = await run({ text: TEXT, up: "left,bottom,top", look: 3 });
    expect(JSON.stringify(line)).toBe(JSON.stringify({ ...TODAY, up: "left,bottom,top", look: 3 }));
    expect(out).toEqual({ text: TEXT });
  });

  it("writes every form Rust gives", async () => {
    const forms: Array<[string, number]> = [
      ["top", 1], ["none", 1], ["left", 1], ["right,top", 2], ["bottom,bottom", 1], ["left,none", 1], ["left,failed", 1],
      ["left,timeout", 1], ["right,bottom,failed", 1], ["left,bottom,timeout", 1],
    ];
    for (const [up, look] of forms) expect((await run({ text: TEXT, up, look })).line, up).toEqual({ ...TODAY, up, look });
  });

  it("writes exactly today's line for an answer without them", async () => {
    const { line } = await run({ text: TEXT });
    expect(JSON.stringify(line)).toBe(JSON.stringify(TODAY));
  });

  it("writes neither when one of them has another form", async () => {
    const ups = [TEXT, `left,${TEXT}`, "", "left,", ",left", "left, top", "LEFT", "left\n", "left;top", "failed", "timeout,top", "left,top,top,top", 7, null, ["left"], { up: "left" }];
    for (const up of ups) expect((await run({ text: TEXT, up, look: 1 })).line, JSON.stringify(up)).toEqual(TODAY);
    for (const look of [0, 4, 1.5, -1, "1", null, undefined, Number.NaN, [1]]) {
      expect((await run({ text: TEXT, up: "left,top", look })).line, String(look)).toEqual(TODAY);
    }
    expect((await run({ text: TEXT, look: 1 })).line).toEqual(TODAY);
  });
});
