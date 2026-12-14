// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { invoke } from "@tauri-apps/api/core";
import { useDetectSettings } from "@/shell/settings/useDetectSettings";

const view = { supported: true, enabled: true, askOtherApps: false, muted: [{ key: "com.google.Chrome", name: "Chrome" }] };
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

  it("update sends the two switches, never the muted list, which the card owns, and keeps the view in step", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(view).mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useDetectSettings(true));
    await settle();
    await act(async () => { result.current.update({ enabled: false }); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("detect_settings_set", { enabled: false, askOtherApps: false });
    expect(result.current.view?.enabled).toBe(false);
    expect(result.current.view?.muted).toEqual(view.muted);
  });

  it("two updates in one tick compose (the second sees the first)", async () => {
    vi.mocked(invoke).mockResolvedValue(view);
    const { result } = renderHook(() => useDetectSettings(true));
    await settle();
    await act(async () => { result.current.update({ enabled: false }); result.current.update({ askOtherApps: true }); });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith("detect_settings_set", { enabled: false, askOtherApps: true });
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
});
