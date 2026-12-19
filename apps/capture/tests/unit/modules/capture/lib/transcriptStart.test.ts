// @vitest-environment jsdom
// The person's choice "Open the transcript when a meeting starts" (lib/transcriptStart.ts), kept in this computer's
// storage under Capture's own key: on unless turned off. Only a stored "0" is off; nothing stored, "1", any other text,
// or storage that cannot be read is on, so a damaged value falls back to the standard. A write the storage refuses is
// ignored, and reading writes nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { TRANSCRIPT_START_KEY, readTranscriptStart, writeTranscriptStart } from "@/modules/capture/lib/transcriptStart";

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe("the stored start choice", () => {
  it("lives under Capture's own key, arvid-capture.transcriptOpen", () => {
    expect(TRANSCRIPT_START_KEY).toBe("arvid-capture.transcriptOpen");
  });

  it("nothing stored is on", () => {
    expect(readTranscriptStart()).toBe(true);
  });

  it("only \"0\" is off; \"1\" and any other text are on", () => {
    const read = (stored: string) => { localStorage.setItem(TRANSCRIPT_START_KEY, stored); return readTranscriptStart(); };
    expect(read("0")).toBe(false);
    expect(["1", "garbage", "false", "off", "", " 0", "00"].map(read)).toEqual([true, true, true, true, true, true, true]);
  });

  it("storage that throws on read is on", () => {
    localStorage.setItem(TRANSCRIPT_START_KEY, "0");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    expect(readTranscriptStart()).toBe(true);
  });

  it("writes \"1\" for on and \"0\" for off, and reads back what it wrote", () => {
    writeTranscriptStart(false);
    expect([localStorage.getItem(TRANSCRIPT_START_KEY), readTranscriptStart()]).toEqual(["0", false]);
    writeTranscriptStart(true);
    expect([localStorage.getItem(TRANSCRIPT_START_KEY), readTranscriptStart()]).toEqual(["1", true]);
  });

  it("a write the storage refuses is ignored", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(() => writeTranscriptStart(false)).not.toThrow();
    expect(localStorage.getItem(TRANSCRIPT_START_KEY)).toBeNull();
  });

  it("reading writes nothing, also a value it does not know", () => {
    localStorage.setItem(TRANSCRIPT_START_KEY, "garbage");
    const set = vi.spyOn(Storage.prototype, "setItem");
    const remove = vi.spyOn(Storage.prototype, "removeItem");
    readTranscriptStart();
    expect([set.mock.calls.length, remove.mock.calls.length]).toEqual([0, 0]);
    expect(localStorage.getItem(TRANSCRIPT_START_KEY)).toBe("garbage");
  });
});
