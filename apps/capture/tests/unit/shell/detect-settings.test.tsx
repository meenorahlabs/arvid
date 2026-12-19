// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { invoke } from "@tauri-apps/api/core";
import { useDetectSettings } from "@/shell/settings/useDetectSettings";

// What Rust answers: the switch, the person's choice (`askOtherApps`: true is Every app, false is Only calls) and the
// muted list. The hook sends the switch and the choice together, never the muted list.
const view = { supported: true, enabled: true, askOtherApps: true, muted: [{ key: "com.google.Chrome", name: "Chrome" }] };
const setCalls = () => vi.mocked(invoke).mock.calls.filter(([c]) => c === "detect_settings_set").map(([, a]) => a);
const settle = () => act(async () => {});

beforeEach(() => { vi.mocked(invoke).mockReset(); });

describe("useDetectSettings", () => {
  it("loads once on mount and exposes the view", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(view);
    const { result } = renderHook(() => useDetectSettings(true));
    expect(result.current.view).toBeNull();
    await settle();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("detect_settings_get");
    expect(result.current.view).toEqual(view);
  });

  it("does not load while closed (the modal only mounts open, but the hook guards it)", async () => {
    renderHook(() => useDetectSettings(false));
    await settle();
    expect(vi.mocked(invoke)).not.toHaveBeenCalled();
  });

  it("loads exactly once even with an inline onError (an effect keyed on the callback would loop)", async () => {
    vi.mocked(invoke).mockResolvedValue(view);
    renderHook(() => useDetectSettings(true, () => {}));
    await settle();
    await settle();
    expect(vi.mocked(invoke)).toHaveBeenCalledTimes(1);
  });

  it("update sends the switch and the choice together, never the muted list, which the card owns, and keeps the view in step", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(view).mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useDetectSettings(true));
    await settle();
    await act(async () => { result.current.update({ enabled: false }); });
    expect(setCalls()).toEqual([{ enabled: false, askOtherApps: true }]);
    expect(Object.keys(setCalls()[0] as object)).toEqual(["enabled", "askOtherApps"]);
    expect(result.current.view?.enabled).toBe(false);
    expect(result.current.view?.muted).toEqual(view.muted);
  });

  it("choosing Only calls sends it with the switch as it is, the view follows, and the switch then sends Only calls too", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(view).mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useDetectSettings(true));
    await settle();
    await act(async () => { result.current.update({ askOtherApps: false }); });
    expect(setCalls()).toEqual([{ enabled: true, askOtherApps: false }]);
    expect(result.current.view?.askOtherApps).toBe(false);
    expect(result.current.view?.enabled).toBe(true);
    expect(result.current.view?.muted).toEqual(view.muted);
    await act(async () => { result.current.update({ enabled: false }); });
    expect(setCalls()[1], "the switch sends the choice as it is, never Every app in its place").toEqual({ enabled: false, askOtherApps: false });
  });

  it("two updates in one tick compose (the second sees the first), each sending the switch and the choice", async () => {
    vi.mocked(invoke).mockResolvedValue(view);
    const { result } = renderHook(() => useDetectSettings(true));
    await settle();
    await act(async () => { result.current.update({ enabled: false }); result.current.update({ askOtherApps: false }); });
    expect(setCalls()).toEqual([{ enabled: false, askOtherApps: true }, { enabled: false, askOtherApps: false }]);
    expect(result.current.view?.enabled).toBe(false);
    expect(result.current.view?.askOtherApps).toBe(false);
  });

  it("unmute invokes detect_unmute with the key and drops the entry from the view", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(view).mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useDetectSettings(true));
    await settle();
    await act(async () => { result.current.unmute("com.google.Chrome"); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("detect_unmute", { key: "com.google.Chrome" });
    expect(result.current.view?.muted).toEqual([]);
  });

  it("a failed load leaves the view null and reports through onError", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("no"));
    const onError = vi.fn();
    const { result } = renderHook(() => useDetectSettings(true, onError));
    await settle();
    expect(result.current.view).toBeNull();
    expect(onError).toHaveBeenCalledWith("detect_settings_get", "Error: no");
  });

  it("a failed save reports through onError", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(view).mockRejectedValueOnce(new Error("disk"));
    const onError = vi.fn();
    const { result } = renderHook(() => useDetectSettings(true, onError));
    await settle();
    await act(async () => { result.current.update({ enabled: false }); });
    expect(onError).toHaveBeenCalledWith("detect_settings_set", "Error: disk");
  });

  it("a non-object answer (a mocked invoke) is no view at all", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useDetectSettings(true));
    await settle();
    expect(result.current.view).toBeNull();
  });

  it("a view without askOtherApps, or with a value that is not true or false, is Every app, and the switch is saved with it", async () => {
    const plain = { supported: true, enabled: true, muted: [] };
    vi.mocked(invoke).mockResolvedValueOnce(plain).mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useDetectSettings(true));
    await settle();
    expect(result.current.view).toEqual({ ...plain, askOtherApps: true });
    await act(async () => { result.current.update({ enabled: false }); });
    expect(setCalls()).toEqual([{ enabled: false, askOtherApps: true }]);
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValueOnce({ ...plain, askOtherApps: "no" });
    const odd = renderHook(() => useDetectSettings(true));
    await settle();
    expect(odd.result.current.view?.askOtherApps).toBe(true);
  });
});
