// @vitest-environment jsdom
// The live meeting's stamp is read once, when the meeting starts, and kept: a change of sign-in during the meeting does
// not change whose meeting it is, and the stamp outlives the end for the last writes. A new Start reads it again, and a
// read that answers after a newer Start is dropped.
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useMeetingStamp } from "@/modules/capture/hooks/useMeetingStamp";
import type { StampSource } from "@/lib/meetingStamp";

const OLA: StampSource = { deviceId: "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a", owner: { kind: "google", email: "ola@fjordlys.example" } };
const PER: StampSource = { deviceId: "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a", owner: { kind: "google", email: "per@fjordlys.example" } };
const T0 = new Date(Date.UTC(2026, 11, 5, 9, 0, 0));
const T1 = new Date(T0.getTime() + 3_600_000);

function later<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe("useMeetingStamp", () => {
  it("reads once per Start and keeps that stamp through the meeting and after it, whoever signs in meanwhile", async () => {
    const read = vi.fn(async () => OLA);
    const { result, rerender } = renderHook(({ at }: { at: Date | null }) => useMeetingStamp(at, read), { initialProps: { at: null } });
    expect(read).not.toHaveBeenCalled();
    expect(result.current).toEqual({});
    rerender({ at: T0 });
    await act(async () => {});
    expect(result.current).toEqual(OLA);
    read.mockImplementation(async () => PER);
    rerender({ at: new Date(T0.getTime()) });
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual(OLA);
    rerender({ at: null });
    await act(async () => {});
    expect(result.current).toEqual(OLA);
    rerender({ at: T1 });
    expect(result.current).toEqual({});
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual(PER);
  });

  it("drops a read that answers after a newer Start", async () => {
    const first = later<StampSource>();
    const second = later<StampSource>();
    const read = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result, rerender } = renderHook(({ at }: { at: Date | null }) => useMeetingStamp(at, read), { initialProps: { at: T0 } });
    rerender({ at: T1 });
    await act(async () => { second.resolve(PER); });
    expect(result.current).toEqual(PER);
    await act(async () => { first.resolve(OLA); });
    expect(result.current).toEqual(PER);
  });
});
