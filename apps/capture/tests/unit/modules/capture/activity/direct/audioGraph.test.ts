import { describe, it, expect, vi } from "vitest";
import { createParcelBatcher, createParcelSender, PARCEL_BYTES } from "@/modules/capture/activity/direct/audioGraph";

const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill).buffer;

describe("the parcel batcher", () => {
  it("is 100 ms of 16 kHz 16-bit sound: 3200 bytes", () => {
    expect(PARCEL_BYTES).toBe(3200);
  });

  it("joins five 20 ms frames (640 bytes) into one parcel", () => {
    const out: Uint8Array[] = [];
    const b = createParcelBatcher((p) => out.push(p));
    for (let i = 0; i < 4; i++) b.push(bytes(640));
    expect(out).toHaveLength(0);
    b.push(bytes(640));
    expect(out).toHaveLength(1);
    expect(out[0].byteLength).toBe(3200);
  });

  it("splits a frame that crosses a parcel edge and keeps the order of the bytes", () => {
    const out: Uint8Array[] = [];
    const b = createParcelBatcher((p) => out.push(p));
    b.push(bytes(3000, 1));
    b.push(bytes(600, 2));
    expect(out).toHaveLength(1);
    // 3000 ones, then 200 twos fill the parcel; 400 twos wait for the next.
    expect(out[0][2999]).toBe(1);
    expect(out[0][3000]).toBe(2);
    b.push(bytes(2800, 3));
    expect(out).toHaveLength(2);
    expect(out[1][399]).toBe(2);
    expect(out[1][400]).toBe(3);
  });

  it("hands out a copy: the next parcel does not overwrite the last", () => {
    const out: Uint8Array[] = [];
    const b = createParcelBatcher((p) => out.push(p));
    b.push(bytes(3200, 7));
    b.push(bytes(3200, 9));
    expect(out[0][0]).toBe(7);
    expect(out[1][0]).toBe(9);
  });
});

describe("the parcel sender", () => {
  const parcel = (v: number) => new Uint8Array(3200).fill(v);

  it("awaits each call before it makes the next", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const releases: Array<() => void> = [];
    const calls: number[] = [];
    const send = vi.fn((_leg: "you" | "them", p: Uint8Array) => {
      calls.push(p[0]);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<void>((res) => releases.push(() => { inFlight--; res(); }));
    });
    const s = createParcelSender(send);
    s.push("you", parcel(1));
    s.push("them", parcel(2));
    s.push("you", parcel(3));
    expect(send).toHaveBeenCalledTimes(1);
    releases.shift()!();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    releases.shift()!();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    releases.shift()!();
    await s.idle();
    expect(maxInFlight).toBe(1);
    expect(calls).toEqual([1, 2, 3]);
  });

  it("keeps going after a call fails", async () => {
    const send = vi.fn()
      .mockRejectedValueOnce(new Error("no transcriber"))
      .mockResolvedValue(undefined);
    const s = createParcelSender(send);
    s.push("you", parcel(1));
    s.push("you", parcel(2));
    await s.idle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(s.failures()).toBe(1);
  });

  it("holds ten seconds at most and drops the oldest", async () => {
    const releases: Array<() => void> = [];
    const seen: number[] = [];
    const send = vi.fn((_l: "you" | "them", p: Uint8Array) => {
      seen.push(p[0]);
      return new Promise<void>((res) => releases.push(res));
    });
    const s = createParcelSender(send);
    s.push("you", parcel(0));           // in flight
    for (let i = 1; i <= 105; i++) s.push("you", parcel(i % 250 + 1));
    while (releases.length) { releases.shift()!(); await Promise.resolve(); await Promise.resolve(); }
    await s.idle();
    expect(seen.length).toBe(101);      // the one in flight plus a full queue of 100
  });

  it("sends nothing after close", async () => {
    const send = vi.fn(async () => {});
    const s = createParcelSender(send);
    s.close();
    s.push("you", parcel(1));
    await s.idle();
    expect(send).not.toHaveBeenCalled();
  });

  it("close drops what is queued but lets the call in flight finish", async () => {
    let release!: () => void;
    const send = vi.fn(() => new Promise<void>((res) => { release = res; }));
    const s = createParcelSender(send);
    s.push("you", parcel(1));
    s.push("you", parcel(2));
    s.close();
    release();
    await s.idle();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("tells the caller about each failure, with the error", async () => {
    const seen: unknown[] = [];
    const s = createParcelSender(async () => { throw "nope"; }, (e) => seen.push(e));
    s.push("you", parcel(1));
    s.push("you", parcel(2));
    await s.idle();
    expect(seen).toEqual(["nope", "nope"]);
  });
});
