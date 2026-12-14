// @vitest-environment jsdom
// What the hook holds for the window: the list Other… finds stays the same array while the service's codes do, and
// storage that refuses a read or a write never stops a press.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useMyLanguages } from "@/modules/capture/hooks/useMyLanguages";
import { APP_LANGUAGES } from "@/modules/capture/lib/languages";

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe("useMyLanguages", () => {
  it("gives the same list while the codes are the same, and a new one when they change", () => {
    const { result, rerender } = renderHook(({ taken }) => useMyLanguages(taken), { initialProps: { taken: ["no", "en"] as string[] | null } });
    const first = result.current.offered;
    rerender({ taken: ["no", "en"] });
    expect(result.current.offered).toBe(first);
    rerender({ taken: ["no", "da"] });
    expect(result.current.offered).not.toBe(first);
    rerender({ taken: null });
    expect(result.current.offered).toBe(APP_LANGUAGES);
  });

  it("reads nothing saved when storage refuses, and a press still holds when it refuses to write", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("no storage"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("no storage"); });
    const { result } = renderHook(() => useMyLanguages(null));
    expect([result.current.yourLang, result.current.theirLang]).toEqual([null, null]);
    act(() => result.current.choose("your", "no", [], APP_LANGUAGES));
    expect(result.current.yourLang).toBe("no");
  });
});
