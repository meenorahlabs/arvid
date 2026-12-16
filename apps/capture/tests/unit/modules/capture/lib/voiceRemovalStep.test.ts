import { describe, it, expect } from "vitest";
import { voiceRemovalStep, type StepInput } from "@/modules/capture/lib/voiceRemovalStep";

const base: StepInput = { meetingOver: true, state: "disconnected", folderName: "m1", rollupDone: false, armed: null, handled: null };
const step = (o: Partial<StepInput>) => voiceRemovalStep({ ...base, ...o });

describe("voiceRemovalStep", () => {
  it("arms when the meeting is over and the relay is down, before the rollup", () => {
    expect(step({})).toBe("arm");
    expect(step({ rollupDone: true })).toBe("arm");
  });
  it("does not arm while the relay is up, even when the meeting is over (an auto-end keeps the recorder running until Stop)", () => {
    for (const state of ["live", "reconnecting", "interrupted", "connecting"]) expect(step({ state }), state).toBe("idle");
  });
  it("does not arm for a meeting that is not over, has no folder, or was handled already", () => {
    expect(step({ meetingOver: false })).toBe("idle");
    expect(step({ folderName: null })).toBe("idle");
    expect(step({ handled: "m1" })).toBe("idle");
    expect(step({ handled: "m0" })).toBe("arm");
  });
  it("an armed job waits for the rollup", () => {
    expect(step({ armed: "m1" })).toBe("wait");
  });
  it("an armed job fires when the rollup is done", () => {
    expect(step({ armed: "m1", rollupDone: true })).toBe("fire");
  });
  it("an armed job fires when Start moves to another folder, or Clear leaves none (the rollup flag is not that meeting's any more)", () => {
    expect(step({ armed: "m1", folderName: "m2", meetingOver: false, rollupDone: false, state: "connecting" })).toBe("fire");
    expect(step({ armed: "m1", folderName: null, meetingOver: false })).toBe("fire");
  });
});
