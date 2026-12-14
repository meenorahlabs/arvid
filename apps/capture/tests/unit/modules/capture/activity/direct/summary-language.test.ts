// The language a summary and a photo description are asked for in, on the person's own cloud: the language's English name
// for every language of the list, never its code, and English only for a language Arvid does not know. The summary's own
// frame keeps the code, because the summary's file is named from it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_LANGUAGES } from "@/modules/capture/lib/languages";
import { makeDescribeImage } from "@/modules/capture/activity/direct/describe";
import { createLocalBus } from "@/modules/capture/activity/direct/localBus";
import { runStopTail } from "@/modules/capture/activity/direct/stopTail";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A meeting in `lang` that ends: the name its summary is asked for in, and the code on the summary's frame. */
async function summary(lang: string): Promise<[string | undefined, unknown]> {
  let asked: string | undefined;
  const frames: Array<{ type: string; lang?: string }> = [];
  const bus = createLocalBus(() => 0);
  bus.reset(false);
  bus.push({ leg: "you", kind: "final", text: "Hello" });
  bus.subscribe((d) => { frames.push(JSON.parse(d)); });
  const done = runStopTail({
    invoke: async (cmd, args) => {
      if (cmd === "ai_summarize") asked = (args as { req: { langName: string } }).req.langName;
      return "Text.";
    },
    bus, trace: () => {}, sender: { idle: async () => {}, failures: () => 0 } as never, unlisten: () => {}, lang, onFlushed: () => {},
  });
  await vi.advanceTimersByTimeAsync(5_000);
  await done;
  return [asked, frames.find((f) => f.type === "summary")?.lang];
}

/** A photo in a meeting in `lang`: the name its description is asked for in. */
async function photo(lang: string): Promise<string | undefined> {
  let asked: string | undefined;
  const describeImage = makeDescribeImage({
    baseUrl: "", token: "", lang, context: () => ({ history: [] }),
    encode: async () => ({ bytes: new Uint8Array([1]), mime: "image/jpeg", reencoded: false }) as never,
    invoke: async (_cmd, args) => { asked = (args as { req: { langName: string } }).req.langName; return { text: "A lamp." }; },
  });
  await describeImage({ bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date(0) });
  return asked;
}

describe("the language asked for on the person's own cloud", () => {
  it("a summary: the name of every language of the list; the summary's file keeps the code", async () => {
    const asked = [];
    for (const { code } of APP_LANGUAGES) asked.push([code, ...(await summary(code))]);
    expect(asked).toEqual(APP_LANGUAGES.map((l) => [l.code, l.name, l.code]));
  });

  it("a photo: the name of every language of the list", async () => {
    const asked = [];
    for (const { code } of APP_LANGUAGES) asked.push([code, await photo(code)]);
    expect(asked).toEqual(APP_LANGUAGES.map((l) => [l.code, l.name]));
  });

  it("an older code reads as its language, and a language Arvid does not know as English", async () => {
    expect([(await summary("nb"))[0], await photo("nn-NO"), await photo("cmn-Hans-CN")]).toEqual(["Norwegian", "Norwegian", "Chinese"]);
    expect([(await summary("is"))[0], await photo("is")]).toEqual(["English", "English"]);
  });
});
