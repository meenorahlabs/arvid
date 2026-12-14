// @vitest-environment jsdom
// The Windows screenshot's steps report in main: Rust sends one report per
// press as the event screenshot:steps, and the screenshot hook writes it as one
// trace line of type screenshot_steps, through the same onTrace the screenshot
// line goes to, so it lands in the meeting's session file. Only the report's
// known keys, and an attempt's known keys, are copied; anything else is
// dropped. The listener lives as long as the hook. The Tauri calls are
// injected; nothing real is invoked or listened to.
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useScreenshot } from "@/modules/capture/hooks/useScreenshot";
import { ATTEMPT_KEYS, SCREENSHOT_STEPS_EVENT, STEPS_KEYS, STEPS_LINE } from "@/modules/capture/lib/screenshot";

const FAILED = {
  answerMs: 100, foreground: "main", status: null, code: null, codeKind: null, reason: null, keys: [],
  hresult: "0x80004005", failedAt: "launch",
};
const ANSWERED = {
  answerMs: 10000, foreground: "main", status: 0, code: 200, codeKind: 4, reason: "Snip taken ok",
  keys: ["Result", "Reason"], hresult: null, failedAt: null,
};
const REPORT = {
  origin: "main", panelOnScreen: true, mainShown: true, mainMinimized: false, mainFocused: true,
  panelHidden: true, mainAside: "quiet", attempts: [FAILED, ANSWERED],
  clipboardMoved: true, clipboardMs: 11400, image: "3x2", imageError: null, formats: null,
  tookFrom: "after-answer", outcome: "taken",
};

function setup(over: { enabled?: boolean; trace?: () => void; listenFails?: boolean } = {}) {
  const handlers = new Map<string, (payload: unknown) => void>();
  const unlisten = vi.fn();
  const listen = vi.fn(async (event: string, handler: (payload: unknown) => void) => {
    if (over.listenFails) throw new Error("no listener");
    handlers.set(event, handler);
    return unlisten;
  });
  const onTrace = vi.fn(over.trace ?? (() => {}));
  const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>) => ({ outcome: "cancelled" }));
  const hook = renderHook(({ enabled }) => useScreenshot({ enabled, addImage: () => "id-1", onTrace, deps: { invoke, listen } }),
    { initialProps: { enabled: over.enabled ?? true } });
  const send = (payload: unknown) => handlers.get(SCREENSHOT_STEPS_EVENT)?.(payload);
  return { hook, listen, unlisten, onTrace, invoke, send };
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const stepsLines = (onTrace: ReturnType<typeof vi.fn>) => onTrace.mock.calls.filter(([type]) => type === "screenshot_steps");

describe("the steps line", () => {
  it("is the event screenshot:steps written as the line screenshot_steps, with exactly these keys", () => {
    expect(SCREENSHOT_STEPS_EVENT).toBe("screenshot:steps");
    expect(STEPS_LINE).toBe("screenshot_steps");
    expect([...STEPS_KEYS].sort()).toEqual([
      "attempts", "clipboardMoved", "clipboardMs", "formats", "image", "imageError", "mainAside", "mainFocused",
      "mainMinimized", "mainShown", "origin", "outcome", "panelHidden", "panelOnScreen", "tookFrom",
    ]);
    expect([...ATTEMPT_KEYS].sort()).toEqual(["answerMs", "code", "codeKind", "failedAt", "foreground", "hresult", "keys", "reason", "status"]);
  });

  it("one report is one line holding the report as it came", async () => {
    const s = setup();
    await settle();
    expect(s.listen).toHaveBeenCalledTimes(1);
    expect(s.listen.mock.calls[0][0]).toBe("screenshot:steps");
    s.send(REPORT);
    expect(s.onTrace.mock.calls).toEqual([["screenshot_steps", REPORT]]);
  });

  it("drops a key it does not know, in the report and in an attempt", async () => {
    const s = setup();
    await settle();
    s.send({ ...REPORT, picture: "iVBORw0KGgo", path: "C:\\Users\\someone\\pic.png", attempts: [{ ...FAILED, token: "abc" }, ANSWERED] });
    expect(s.onTrace.mock.calls).toEqual([["screenshot_steps", REPORT]]);
  });

  it("copies at most two attempts, and only attempts that are objects", async () => {
    const s = setup();
    await settle();
    s.send({ ...REPORT, attempts: [FAILED, "launch", ANSWERED, FAILED] });
    expect(stepsLines(s.onTrace)).toEqual([["screenshot_steps", REPORT]]);
  });

  it("leaves out a key the report lacks and invents none", async () => {
    const s = setup();
    await settle();
    s.send({ origin: "panel", outcome: "cancelled" });
    expect(s.onTrace.mock.calls).toEqual([["screenshot_steps", { origin: "panel", outcome: "cancelled" }]]);
  });

  it("writes nothing for a payload that is not an object", async () => {
    const s = setup();
    await settle();
    for (const payload of [null, undefined, "taken", 3, [REPORT]]) s.send(payload);
    expect(s.onTrace).not.toHaveBeenCalled();
  });

  it("is written whatever enabled says: it is the report of a press that ran", async () => {
    const s = setup({ enabled: false });
    await settle();
    s.send(REPORT);
    expect(stepsLines(s.onTrace)).toHaveLength(1);
  });

  it("breaks nothing when the trace throws or the listener cannot be made", async () => {
    const throwing = setup({ trace: () => { throw new Error("disk full"); } });
    await settle();
    expect(() => throwing.send(REPORT)).not.toThrow();
    const deaf = setup({ listenFails: true });
    await settle();
    await act(async () => { await deaf.hook.result.current.take("main"); });
    expect(deaf.invoke).toHaveBeenCalledWith("screenshot_take", { origin: "main" });
    expect(deaf.onTrace.mock.calls).toEqual([["screenshot", { at: "cancelled", origin: "main" }]]);
  });

  it("has one listener for the hook's life, removed when the hook goes", async () => {
    const s = setup();
    await settle();
    s.hook.rerender({ enabled: false });
    s.hook.rerender({ enabled: true });
    expect(s.listen).toHaveBeenCalledTimes(1);
    s.hook.unmount();
    expect(s.unlisten).toHaveBeenCalledTimes(1);
  });

  it("a press writes its screenshot line as before, and the steps line comes from the event only", async () => {
    const s = setup();
    await settle();
    await act(async () => { await s.hook.result.current.take("panel"); });
    expect(s.onTrace.mock.calls).toEqual([["screenshot", { at: "cancelled", origin: "panel" }]]);
  });
});
