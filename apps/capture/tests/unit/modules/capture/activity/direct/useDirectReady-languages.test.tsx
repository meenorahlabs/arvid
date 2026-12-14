// @vitest-environment jsdom
// Which languages the service in use takes, as the open build's pages get it from Rust's answer: our codes on the person's
// own cloud, and null where there is nothing to cut the list by: an Arvid account, not known yet, an answer without the
// field, or one that can't be read. It follows every new answer, and a sign-out takes the codes away at once.
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useDirectReady, type ReadyDeps } from "@/modules/capture/activity/direct/useDirectReady";
import { APP_LANGUAGES, offeredLanguages } from "@/modules/capture/lib/languages";

const flush = () => act(async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); });

/** The hook over a Rust side that gives these answers one after the other, the last one for good. */
async function mount(...answers: Array<() => Promise<unknown>>) {
  let handler: (e: { payload: unknown }) => void = () => {};
  const deps: ReadyDeps = {
    invoke: () => (answers.length > 1 ? answers.shift()! : answers[0])(),
    listen: async (_event, h) => { handler = h; return () => {}; },
  };
  const { result } = renderHook(() => useDirectReady({ serverUrl: "", token: "" }, deps));
  const before = result.current.languages;
  await flush();
  return {
    before,
    now: () => result.current,
    focus: async () => { act(() => { window.dispatchEvent(new Event("focus")); }); await flush(); },
    login: async (status: string) => { act(() => { handler({ payload: { status } }); }); },
  };
}
const says = (over: Record<string, unknown>) => async () => ({ ready: true, reason: null, account: false, ...over });
const TWO = ["no", APP_LANGUAGES[6].code];

describe("the languages of the service in use", () => {
  it("the person's own cloud: the codes as Rust gives them, which cut the list", async () => {
    const h = await mount(says({ languages: TWO }));
    expect([h.before, h.now().languages]).toEqual([null, TWO]);
    expect(offeredLanguages(h.now().languages).map((l) => l.code)).toEqual(TWO);
  });

  it("an Arvid account: null, the whole list", async () => {
    const h = await mount(says({ account: true, languages: null }));
    expect([h.now().account, h.now().languages]).toEqual([true, null]);
    expect(offeredLanguages(h.now().languages)).toEqual(APP_LANGUAGES);
  });

  it("not known yet, not signed in, and a question that fails: null, and not ready", async () => {
    const answers = [() => new Promise(() => {}), says({ ready: false, reason: "Sign in in Settings to use AI", languages: null }), async () => { throw new Error("no"); }];
    for (const answer of answers) {
      const h = await mount(answer);
      expect([h.now().ready, h.now().languages]).toEqual([false, null]);
    }
  });

  it("an answer without the field, from an older Rust side: null, and still ready", async () => {
    const h = await mount(says({}));
    expect([h.now().ready, h.now().languages]).toEqual([true, null]);
  });

  it("anything else than a list of texts with at least one in it: null, and still ready", async () => {
    for (const languages of ["no", 7, true, {}, { 0: "no", length: 1 }, [], [7], ["no", 7], ["no", null], [["no"]]]) {
      const h = await mount(says({ languages }));
      expect([h.now().ready, h.now().languages], JSON.stringify(languages)).toEqual([true, null]);
    }
  });

  it("follows the answer: another setup when the window gets the focus, and nothing at once when the person is signed out", async () => {
    const h = await mount(says({ languages: TWO }), says({ languages: ["no"] }), () => new Promise(() => {}));
    expect(h.now().languages).toEqual(TWO);
    await h.focus();
    expect(h.now().languages).toEqual(["no"]);
    await h.login("needsSignIn");
    expect([h.now().ready, h.now().languages]).toEqual([false, null]);
  });
});
