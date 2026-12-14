// @vitest-environment jsdom
// A Screenshot press in main (Rulings 3, 7 and 8): the hook calls Rust's
// screenshot_take with where the press came from, and each answer is either
// taken into the meeting as a screenshot, told in one line, or quietly
// nothing. A taken picture arrives as raw bytes, an ArrayBuffer: a PNG as it
// is, or pixels after a 12-byte header; every other answer is one small
// object. Rust moves Arvid's windows and holds one screenshot at a time, so
// the hook keeps no timer and no busy flag of its own. The Tauri calls are
// injected; nothing real is invoked.
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useScreenshot } from "@/modules/capture/hooks/useScreenshot";
import { SCREEN_SETTINGS_URL, readOutcome, type ScreenshotOrigin } from "@/modules/capture/lib/screenshot";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
const buf = (bytes: number[]) => new Uint8Array(bytes).buffer;
const u32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
/** Windows' pixels as Rust sends them: the letters RGBA, width and height as little-endian u32, then the bytes. */
const pixels = (width: number, height: number, bytes: number[]) => buf([0x52, 0x47, 0x42, 0x41, ...u32(width), ...u32(height), ...bytes]);
const TAKEN_PNG = buf(PNG);
const RGBA = [255, 0, 0, 255, 0, 255, 0, 255];
const TAKEN_RGBA = pixels(2, 1, RGBA);
const ENCODED = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]);

function setup(answer: unknown, over: { enabled?: boolean; added?: string | false } = {}) {
  const calls: Array<[string, unknown]> = [];
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd !== "screenshot_take") return undefined;
    return typeof answer === "function" ? (answer as () => Promise<unknown>)() : answer;
  });
  const openUrl = vi.fn(async (_url: string) => {});
  const rgbaToPng = vi.fn(async (_rgba: Uint8ClampedArray, _w: number, _h: number) => ENCODED);
  const addImage = vi.fn((_b: Uint8Array, _m: string, _s: string, _k?: string): string | false => over.added ?? "id-1");
  const onTrace = vi.fn();
  const hook = renderHook(({ enabled }) => useScreenshot({ enabled, addImage, onTrace, deps: { invoke, openUrl, rgbaToPng } }),
    { initialProps: { enabled: over.enabled ?? true } });
  const press = async (origin: ScreenshotOrigin) => { await act(async () => { await hook.result.current.take(origin); }); };
  return { hook, press, calls, invoke, openUrl, rgbaToPng, addImage, onTrace };
}
const takes = (calls: Array<[string, unknown]>) => calls.filter(([c]) => c === "screenshot_take");
const presents = (calls: Array<[string, unknown]>) => calls.filter(([c]) => c === "main_present");

describe("the press", () => {
  for (const origin of ["main", "panel", "shortcut"] as const) {
    it(`calls screenshot_take once with origin '${origin}'`, async () => {
      const s = setup({ outcome: "cancelled" });
      await s.press(origin);
      expect(takes(s.calls)).toEqual([["screenshot_take", { origin }]]);
    });
  }

  it("does nothing at all outside a meeting (enabled false): no call, no trace", async () => {
    const s = setup(TAKEN_PNG, { enabled: false });
    await s.press("panel");
    expect(s.invoke).not.toHaveBeenCalled();
    expect(s.onTrace).not.toHaveBeenCalled();
  });

  it("reads enabled at the press: a meeting that ended since the hook was made takes nothing", async () => {
    const s = setup(TAKEN_PNG);
    s.hook.rerender({ enabled: false });
    await s.press("main");
    expect(s.invoke).not.toHaveBeenCalled();
  });

  it("a second press while one runs is sent too (Rust refuses it or cancels with it), and each answer is handled once", async () => {
    let first!: (v: unknown) => void;
    const answers = [() => new Promise((r) => { first = r; }), async () => ({ outcome: "cancelled" })];
    const s = setup(() => answers.shift()!());
    let p1!: Promise<void>;
    act(() => { p1 = s.hook.result.current.take("main"); });
    await s.press("shortcut");
    await act(async () => { first(TAKEN_PNG); await p1; });
    expect(takes(s.calls).map(([, a]) => a)).toEqual([{ origin: "main" }, { origin: "shortcut" }]);
    expect(s.addImage).toHaveBeenCalledTimes(1);
  });
});

describe("taken", () => {
  it("a PNG lands as it came: addImage(the PNG's bytes, image/png, screen, screenshot), and no line", async () => {
    const s = setup(TAKEN_PNG);
    await s.press("main");
    expect(s.addImage).toHaveBeenCalledTimes(1);
    const [bytes, mime, source, kind] = s.addImage.mock.calls[0];
    expect(Array.from(bytes)).toEqual(PNG);
    expect([mime, source, kind]).toEqual(["image/png", "screen", "screenshot"]);
    expect(s.rgbaToPng).not.toHaveBeenCalled();
    expect(s.hook.result.current.notice).toBeNull();
  });

  it("Windows' pixels are encoded to PNG in the webview (the RGBA bytes after the header, width, height), then land", async () => {
    const s = setup(TAKEN_RGBA);
    await s.press("panel");
    expect(s.rgbaToPng).toHaveBeenCalledTimes(1);
    const [rgba, width, height] = s.rgbaToPng.mock.calls[0];
    expect(rgba).toBeInstanceOf(Uint8ClampedArray);
    expect([Array.from(rgba), width, height]).toEqual([RGBA, 2, 1]);
    expect(s.addImage.mock.calls[0][0]).toBe(ENCODED);
  });

  it("pixels whose count is not width × height × 4 are not taken: the noImage line", async () => {
    const s = setup(pixels(3, 1, RGBA));
    await s.press("main");
    expect(s.rgbaToPng).not.toHaveBeenCalled();
    expect(s.addImage).not.toHaveBeenCalled();
    expect(s.hook.result.current.notice).toBe("noImage");
  });

  it("an encoder that fails is the noImage line and nothing is added", async () => {
    const s = setup(TAKEN_RGBA);
    s.rgbaToPng.mockRejectedValueOnce(new Error("no canvas"));
    await s.press("main");
    expect(s.addImage).not.toHaveBeenCalled();
    expect(s.hook.result.current.notice).toBe("noImage");
  });

  it("after the meeting ended addImage refuses: today's refused line, and main is not brought forward", async () => {
    const s = setup(TAKEN_PNG, { added: false });
    await s.press("panel");
    expect(s.hook.result.current.notice).toBe("refused");
    expect(presents(s.calls)).toEqual([]);
  });

  it("a screenshot that lands clears an earlier line", async () => {
    const answers: unknown[] = [{ outcome: "denied" }, TAKEN_PNG];
    const s = setup(async () => answers.shift());
    await s.press("main");
    expect(s.hook.result.current.notice).toBe("denied");
    await s.press("main");
    expect(s.hook.result.current.notice).toBeNull();
  });
});

describe("the other answers", () => {
  const ROWS: Array<[string, unknown, string | null]> = [
    ["cancelled", { outcome: "cancelled" }, null],
    ["timeout", { outcome: "timeout" }, null],
    ["denied", { outcome: "denied" }, "denied"],
    ["unavailable", { outcome: "unavailable" }, "unavailable"],
    ["noImage", { outcome: "noImage" }, "noImage"],
    ["an unknown outcome", { outcome: "later" }, "noImage"],
    ["no answer at all", undefined, "noImage"],
  ];
  for (const [name, answer, notice] of ROWS) {
    it(`${name}: line ${String(notice)}, nothing added`, async () => {
      const s = setup(answer);
      await s.press("main");
      expect(s.hook.result.current.notice).toBe(notice);
      expect(s.addImage).not.toHaveBeenCalled();
    });
  }

  it("cancelled and timeout leave an earlier line as it was", async () => {
    const answers: unknown[] = [{ outcome: "unavailable" }, { outcome: "cancelled" }, { outcome: "timeout" }];
    const s = setup(async () => answers.shift());
    for (let i = 0; i < 3; i += 1) await s.press("main");
    expect(s.hook.result.current.notice).toBe("unavailable");
  });

  it("a rejected call is the unavailable sentence, traced as an error", async () => {
    const s = setup(() => Promise.reject(new Error("unknown variant `dock`")));
    await s.press("main");
    expect(s.hook.result.current.notice).toBe("unavailable");
    expect(s.onTrace.mock.calls).toEqual([["screenshot", { at: "error", origin: "main" }]]);
  });

  it("a told answer to a panel or shortcut press brings main forward once; a press from main does not, nor does a quiet or taken answer; main is never restored", async () => {
    const CASES: Array<[ScreenshotOrigin, unknown, number]> = [
      ["panel", { outcome: "denied" }, 1], ["shortcut", { outcome: "noImage" }, 1], ["panel", { outcome: "unavailable" }, 1],
      ["main", { outcome: "denied" }, 0], ["panel", { outcome: "cancelled" }, 0], ["shortcut", { outcome: "timeout" }, 0],
      ["panel", TAKEN_PNG, 0],
    ];
    for (const [origin, answer, want] of CASES) {
      const s = setup(answer);
      await s.press(origin);
      expect(presents(s.calls), `${origin} ${JSON.stringify(answer).slice(0, 30)}`).toHaveLength(want);
      expect(s.calls.filter(([c]) => c === "main_restore")).toEqual([]);
    }
  });
});

describe("the trace", () => {
  it("one line per answer: the outcome's word and the origin, never the picture or its size", async () => {
    const s = setup(TAKEN_PNG);
    await s.press("panel");
    expect(s.onTrace.mock.calls).toEqual([["screenshot", { at: "taken", origin: "panel" }]]);
    expect(JSON.stringify(s.onTrace.mock.calls)).not.toMatch(/\d/);
  });

  it("a malformed answer is traced as malformed", async () => {
    const s = setup(buf([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]));
    await s.press("main");
    expect(s.onTrace.mock.calls).toEqual([["screenshot", { at: "malformed", origin: "main" }]]);
  });
});

describe("Open System Settings", () => {
  it("opens the Screen Recording pane's address through the opener; a refusal is swallowed and the sentence stays", async () => {
    const s = setup({ outcome: "denied" });
    await s.press("main");
    s.openUrl.mockRejectedValueOnce(new Error("not allowed"));
    act(() => { s.hook.result.current.openSettings(); });
    await act(async () => {});
    expect(s.openUrl.mock.calls).toEqual([["x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"]]);
    expect(SCREEN_SETTINGS_URL).toBe("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture");
    expect(s.hook.result.current.notice).toBe("denied");
  });
});

describe("readOutcome", () => {
  it("takes exactly shotc's answers (a PNG buffer as it is, pixels after their 12-byte header, the five small objects) and nothing else", () => {
    const png = readOutcome(TAKEN_PNG);
    expect(png).toEqual({ outcome: "taken", image: { format: "png", bytes: new Uint8Array(PNG) } });
    expect(png?.outcome === "taken" && png.image.format === "png" && png.image.bytes.buffer).toBe(TAKEN_PNG);  // a view, never a copy
    expect(readOutcome(TAKEN_RGBA)).toEqual({ outcome: "taken", image: { format: "rgba", rgba: new Uint8ClampedArray(RGBA), width: 2, height: 1 } });
    // 258 = 0x0102: the header is little-endian.
    expect(readOutcome(pixels(258, 1, new Array(258 * 4).fill(9)))).toMatchObject({ outcome: "taken", image: { format: "rgba", width: 258, height: 1 } });
    for (const o of ["cancelled", "denied", "unavailable", "noImage", "timeout"]) {
      expect(readOutcome({ outcome: o })).toEqual({ outcome: o });
    }
    const BAD: Array<[string, unknown]> = [
      ["null", null], ["a word", "taken"], ["an empty object", {}], ["snake case", { outcome: "no_image" }],
      ["a taken object (never sent)", { outcome: "taken" }],
      ["the old base64 object", { outcome: "taken", image: { format: "png", data: "iVBORw0KGgo=" } }],
      ["an empty buffer", buf([])], ["a PNG signature cut short", buf(PNG.slice(0, 7))],
      ["neither form (a GIF)", buf([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])],
      ["a header cut short", buf([0x52, 0x47, 0x42, 0x41, 2, 0, 0, 0, 1, 0, 0])],
      ["width 0", pixels(0, 1, [])], ["height 0", pixels(1, 0, [])],
      ["one byte too many", pixels(2, 1, [...RGBA, 0])], ["one byte too few", pixels(2, 1, RGBA.slice(1))],
      ["a big-endian header", buf([0x52, 0x47, 0x42, 0x41, 0, 0, 0, 2, 0, 0, 0, 1, ...RGBA])],
    ];
    for (const [name, bad] of BAD) {
      expect(readOutcome(bad), name).toBeNull();
    }
  });
});
