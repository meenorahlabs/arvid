// The window's half of the meeting stamp: what Rust answers (this computer, the signed-in owner, what makes each
// output) read once and checked, and the fields a writer puts into meeting.json. An Arvid account meeting adds the
// Start answer's account, person and profile number; a company's own cloud passes its owner and services through. An
// upload and an Arvid Help question name no service. Every meeting is private.
import { describe, expect, it, vi } from "vitest";
import { readStampSource, stampOf, type StampSource } from "@/lib/meetingStamp";
import { metadataToJson } from "@/lib/meeting-metadata";

const DEVICE = "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a";
const PLATFORM = { service: "arvid-platform" as const };
const ACCOUNT: StampSource = { deviceId: DEVICE, owner: { kind: "arvid-account" }, madeWith: { transcript: PLATFORM, summary: PLATFORM, pictures: PLATFORM } };
const OLA: StampSource = {
  deviceId: DEVICE,
  owner: { kind: "google", id: "google:1047", email: "ola@fjordlys.example", company: "fjordlys.example" },
  madeWith: {
    transcript: { service: "google-vertex", model: "gemini-3.5-transcribe-live" },
    summary: { service: "google-vertex", model: "gemini-3.5-flash" },
    pictures: { service: "google-vertex", model: "gemini-3.5-flash" },
  },
};
const START = { owner: { account: "a-fjordlys", person: "17" }, profile: 4 };
const ON_PLATFORM_4 = { service: "arvid-platform", profile: 4 };

describe("readStampSource", () => {
  it("asks Rust once for meeting_stamp_get and keeps what it answered", async () => {
    const invoke = vi.fn(async () => OLA as unknown);
    expect(await readStampSource(invoke)).toEqual(OLA);
    expect(invoke.mock.calls).toEqual([["meeting_stamp_get"]]);
  });

  it("never rejects: a refusal or a broken answer is an empty stamp, and a value of the wrong kind is dropped", async () => {
    expect(await readStampSource(vi.fn(async () => { throw new Error("Only the main window can read the meeting stamp"); }))).toEqual({});
    expect(await readStampSource(() => { throw new Error("no Tauri"); })).toEqual({});
    for (const answer of [null, undefined, "x", 7, []]) {
      expect(await readStampSource(vi.fn(async () => answer as unknown)), String(answer)).toEqual({});
    }
    expect(await readStampSource(vi.fn(async () => ({ deviceId: 7, owner: "ola", madeWith: [], extra: "x" }) as unknown))).toEqual({});
    expect(await readStampSource(vi.fn(async () => ({ deviceId: "", owner: { email: "ola@fjordlys.example" } }) as unknown))).toEqual({});
  });
});

describe("stampOf", () => {
  it("an account meeting: the Start answer's account, person and profile number join the Rust stamp", () => {
    expect(stampOf(ACCOUNT, "0.1.7", { start: START, made: true })).toEqual({
      appVersion: "0.1.7", deviceId: DEVICE, visibility: "private",
      owner: { kind: "arvid-account", account: "a-fjordlys", person: "17" },
      madeWith: { transcript: ON_PLATFORM_4, summary: ON_PLATFORM_4, pictures: ON_PLATFORM_4 },
    });
  });

  it("an account meeting whose Start answer is missing or partial writes what it has, never a guess", () => {
    expect(stampOf(ACCOUNT, "0.1.7", { start: { owner: { account: "a-fjordlys" } }, made: true }).owner).toEqual({ kind: "arvid-account", account: "a-fjordlys" });
    const none = stampOf(ACCOUNT, "0.1.7", { start: null, made: true });
    expect(none.owner).toEqual({ kind: "arvid-account" });
    expect(none.madeWith).toEqual({ transcript: PLATFORM, summary: PLATFORM, pictures: PLATFORM });
    expect(stampOf({}, "0.1.7", { start: START, made: true })).toEqual({
      appVersion: "0.1.7", visibility: "private", owner: { kind: "arvid-account", account: "a-fjordlys", person: "17" },
    });
  });

  it("a company's own cloud: the signed-in owner and its services pass through", () => {
    expect(stampOf(OLA, "0.1.7", { made: true })).toEqual({ appVersion: "0.1.7", visibility: "private", ...OLA });
    expect(stampOf(OLA, "0.1.7", { start: START, made: true })).toEqual(stampOf(OLA, "0.1.7", { made: true }));
  });

  it("an upload and an Arvid Help question name no service; a missing piece is left out", () => {
    for (const source of [OLA, ACCOUNT]) expect("madeWith" in stampOf(source, "0.1.7", { start: START, made: false })).toBe(false);
    expect(stampOf({}, undefined, { made: true })).toEqual({ visibility: "private" });
    expect(stampOf({}, "", { made: false })).toEqual({ visibility: "private" });
  });

  it("takes the live meeting's choice and nothing else; without one every writer stamps private", () => {
    expect(stampOf(ACCOUNT, "0.1.7", { start: START, made: true, visibility: "team" }).visibility).toBe("team");
    expect(stampOf(OLA, "0.1.7", { made: true, visibility: "private" }).visibility).toBe("private");
    expect(stampOf(OLA, "0.1.7", { made: false }).visibility).toBe("private");
    for (const odd of ["Team", " team", "", "public", null, undefined]) {
      expect(stampOf(OLA, "0.1.7", { made: true, visibility: odd as never }).visibility, String(odd)).toBe("private");
    }
    const meta = JSON.parse(metadataToJson({ name: "Kundemøte Fjordlys", ...stampOf(ACCOUNT, "0.1.7", { start: START, made: true, visibility: "team" }) }));
    expect(meta.visibility).toBe("team");
  });

  it("reaches meeting.json through the serializer as the account example", () => {
    const meta = JSON.parse(metadataToJson({ name: "Kundemøte Fjordlys", ...stampOf(ACCOUNT, "0.1.7", { start: START, made: true }) }));
    expect(meta).toEqual({
      schemaVersion: 2, name: "Kundemøte Fjordlys", appVersion: "0.1.7",
      owner: { kind: "arvid-account", account: "a-fjordlys", person: "17" }, deviceId: DEVICE, visibility: "private",
      madeWith: { transcript: ON_PLATFORM_4, summary: ON_PLATFORM_4, pictures: ON_PLATFORM_4 },
    });
  });
});
