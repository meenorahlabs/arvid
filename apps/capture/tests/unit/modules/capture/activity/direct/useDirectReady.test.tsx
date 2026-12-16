// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useDirectReady, type ReadyDeps } from "@/modules/capture/activity/direct/useDirectReady";
import { makeT } from "@/shell/services";

type Handler = (e: { payload: unknown }) => void;
const SETTINGS = { serverUrl: "", token: "" };
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function rig(answer: () => Promise<unknown>) {
  const log: string[] = [];
  let handler: Handler | null = null;
  const deps: ReadyDeps = {
    invoke: (async (cmd: string) => { log.push(`invoke:${cmd}`); return answer(); }) as ReadyDeps["invoke"],
    listen: (async (ev: string, h: Handler) => { log.push(`listen:${ev}`); handler = h; return () => { log.push("unlisten"); }; }) as ReadyDeps["listen"],
  };
  return { deps, log, emit: (payload: unknown) => handler?.({ payload }) };
}

describe("useDirectReady", () => {
  it("is not ready until the status is known, and names the sign-in hint", async () => {
    const r = rig(() => new Promise(() => {}));
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(result.current.ready).toBe(false);
    expect(makeT("en")(result.current.notReadyHintKey)).toBe("Sign in in Settings ⌘, to use AI, and add the project");
  });

  it("is known only once an answer or a failed ask has come, and unknown again after a sign-in event", async () => {
    const answers: Array<(v: unknown) => void> = [];
    const r = rig(() => new Promise((res) => { answers.push(res); }));
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(result.current.known).toBe(false);
    await act(async () => { answers[0]({ ready: false, reason: "Sign in in Settings to use AI" }); await Promise.resolve(); });
    expect(result.current.known).toBe(true);
    act(() => { r.emit({ status: "signingIn" }); });
    expect(result.current.known).toBe(false);
    await act(async () => { answers[1]({ ready: true, reason: null }); await Promise.resolve(); });
    expect([result.current.known, result.current.ready]).toEqual([true, true]);
    const failed = rig(async () => { throw new Error("no"); });
    const f = renderHook(() => useDirectReady(SETTINGS, failed.deps));
    await flush();
    expect([f.result.current.known, f.result.current.ready]).toEqual([true, false]);
  });

  it("signed out: not ready", async () => {
    const r = rig(async () => ({ ready: false, reason: "Sign in in Settings to use AI" }));
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(result.current.ready).toBe(false);
  });

  it("signed in with a project: ready", async () => {
    const r = rig(async () => ({ ready: true, reason: null }));
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(result.current.ready).toBe(true);
  });

  it("reads account from the answer: true only when it is exactly true", async () => {
    for (const [answer, want] of [[{ ready: true, reason: null, account: true }, true], [{ ready: true, reason: null }, false], [{ ready: true, account: "yes" }, false]] as const) {
      const r = rig(async () => answer);
      const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
      await flush();
      expect(result.current.account).toBe(want);
    }
    const failed = rig(async () => { throw new Error("no"); });
    const { result } = renderHook(() => useDirectReady(SETTINGS, failed.deps));
    await flush();
    expect(result.current.account).toBe(false);
  });

  it("a failed question means not ready", async () => {
    const r = rig(async () => { throw new Error("no"); });
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(result.current.ready).toBe(false);
  });

  it("listens for login:status before it asks", async () => {
    const r = rig(async () => ({ ready: true, reason: null }));
    renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(r.log.slice(0, 2)).toEqual(["listen:login:status", "invoke:ai_status_get"]);
  });

  it("a change to needsSignIn turns ready off at once", async () => {
    const r = rig(async () => ({ ready: true, reason: null }));
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(result.current.ready).toBe(true);
    act(() => { r.emit({ status: "needsSignIn" }); });
    expect(result.current.ready).toBe(false);
  });

  it("an answer still in flight cannot undo a later needsSignIn", async () => {
    const answers: Array<(v: unknown) => void> = [];
    const r = rig(() => new Promise((res) => { answers.push(res); }));
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    act(() => { r.emit({ status: "needsSignIn" }); });
    await act(async () => { answers[0]({ ready: true, reason: null }); await Promise.resolve(); });
    expect(result.current.ready).toBe(false);
  });

  // One test per reason Rust gives (pinned on its side by the_status_table and the_reasons_the_status_shows).
  const hintFor = async (reason: string | null) => {
    const r = rig(async () => ({ ready: false, reason }));
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    return { key: result.current.notReadyHintKey, text: makeT("en")(result.current.notReadyHintKey) };
  };

  it("signed out: the sign-in hint", async () => {
    expect(await hintFor("Sign in in Settings to use AI")).toEqual({ key: "capture.setup.aiSignInTitle", text: "Sign in in Settings \u2318, to use AI" });
  });

  it("no project: the ai.json hint", async () => {
    expect(await hintFor("Add the Google Cloud project (ai.json)")).toEqual({
      key: "capture.setup.aiProjectTitle",
      text: "Import the setup files in Settings ⌘, → Account to use AI",
    });
  });

  it("an invalid ai.json: the fix-it-and-restart hint", async () => {
    expect(await hintFor("ai.json: only the eu location is supported. Fix it, then restart Arvid")).toEqual({
      key: "capture.setup.aiProjectInvalidTitle",
      text: "The AI setup file is not valid. Import the setup files again in Settings.",
    });
  });

  it("any other reason, and none, and the time before the first answer: the general hint", async () => {
    for (const reason of ["Direct mode is off", "Something new", "", null]) {
      expect((await hintFor(reason)).key, String(reason)).toBe("capture.setup.aiNotReadyTitle");
    }
    const r = rig(() => new Promise(() => {}));
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    expect(result.current.notReadyHintKey).toBe("capture.setup.aiNotReadyTitle");
  });

  it("keeps the general hint when it is ready", async () => {
    const r = rig(async () => ({ ready: true, reason: "ignored" }));
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(result.current.notReadyHintKey).toBe("capture.setup.aiNotReadyTitle");
  });

  it("asks again when the window gains focus, so a project added after signing in is picked up", async () => {
    const answers = [{ ready: false, reason: "Add the Google Cloud project (ai.json)" }, { ready: true, reason: null }];
    const r = rig(async () => answers.shift());
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(result.current.ready).toBe(false);
    act(() => { window.dispatchEvent(new Event("focus")); });
    await flush();
    expect(result.current.ready).toBe(true);
  });

  it("asks again on every login:status event, to learn the reason", async () => {
    const r = rig(async () => ({ ready: false, reason: "Sign in in Settings to use AI" }));
    renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    act(() => { r.emit({ status: "needsSignIn" }); });
    await flush();
    expect(r.log.filter((l) => l === "invoke:ai_status_get")).toHaveLength(2);
  });

  it("stops asking on focus after it unmounts", async () => {
    const r = rig(async () => ({ ready: true, reason: null }));
    const { unmount } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    unmount();
    act(() => { window.dispatchEvent(new Event("focus")); });
    await flush();
    expect(r.log.filter((l) => l === "invoke:ai_status_get")).toHaveLength(1);
  });

  it("a sign-in asks again, because the project decides the rest", async () => {
    const answers = [{ ready: false, reason: "Sign in in Settings to use AI" }, { ready: true, reason: null }];
    const r = rig(async () => answers.shift());
    const { result } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    expect(result.current.ready).toBe(false);
    act(() => { r.emit({ status: "signedIn" }); });
    await flush();
    expect(result.current.ready).toBe(true);
    expect(r.log.filter((l) => l === "invoke:ai_status_get")).toHaveLength(2);
  });

  it("stops listening when it unmounts", async () => {
    const r = rig(async () => ({ ready: true, reason: null }));
    const { unmount } = renderHook(() => useDirectReady(SETTINGS, r.deps));
    await flush();
    unmount();
    expect(r.log).toContain("unlisten");
  });

  it("does not read the gateway settings", async () => {
    const r = rig(async () => ({ ready: true, reason: null }));
    const { result } = renderHook(() => useDirectReady({ serverUrl: "https://x.test", token: "t" }, r.deps));
    await flush();
    expect(result.current.ready).toBe(true);
    const r2 = rig(async () => ({ ready: false, reason: "x" }));
    const b = renderHook(() => useDirectReady({ serverUrl: "https://x.test", token: "t" }, r2.deps));
    await flush();
    expect(b.result.current.ready).toBe(false);
    void vi;
  });
});
