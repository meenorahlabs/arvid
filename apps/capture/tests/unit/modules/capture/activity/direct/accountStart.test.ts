// @vitest-environment jsdom
// An Arvid account meeting's Start answer (the create answer the tap sees): Arvid reads the account, the person and
// the profile's plain number (`profile_number`) from it, nothing else, and holds them for that meeting only, until the
// next Start answer. The answer's own `profile` key is the caption buffer's style name and is never read.
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  _resetAccountStartForTests, accountStartFor, noteStartAnswer, readStartAnswer, useAccountStart,
} from "@/modules/capture/activity/direct/accountStart";
import { stampOf } from "@/lib/meetingStamp";
import { metadataToJson } from "@/lib/meeting-metadata";

const ID = "m-0123456789abcdef0123456789abcdef";
const NEXT = "m-fedcba9876543210fedcba9876543210";
const ANSWER = { id: ID, access: "acc-test", hours: { balance_min: 142 }, photos: { left: 80 }, profile: "ceremony", owner: { account: "a-fjordlys", person: "17" }, profile_number: 4 };

afterEach(() => { _resetAccountStartForTests(); });

describe("the Start answer's owner and profile", () => {
  it("reads the account, the person and the profile number, and nothing else", () => {
    expect(readStartAnswer({ ...ANSWER, profileName: "Standard", vendor: "google", model: "gemini-3.5-flash", region: "europe-west4" }))
      .toEqual({ eventId: ID, owner: { account: "a-fjordlys", person: "17" }, profile: 4 });
  });

  it("an answer without the fields, or with the wrong kinds, reads as far as it is right", () => {
    expect(readStartAnswer({ id: ID })).toEqual({ eventId: ID });
    expect(readStartAnswer({ id: ID, owner: { account: "a-fjordlys" } })).toEqual({ eventId: ID, owner: { account: "a-fjordlys" } });
    for (const person of [17, "", null]) {
      expect(readStartAnswer({ id: ID, owner: { account: "a-fjordlys", person } }), String(person)).toEqual({ eventId: ID, owner: { account: "a-fjordlys" } });
    }
    for (const owner of [{ person: "17" }, { account: "" }, { account: 5, person: "17" }, "a-fjordlys", null, []]) {
      expect(readStartAnswer({ id: ID, owner }), JSON.stringify(owner)).toEqual({ eventId: ID });
    }
    for (const profileNumber of [0, -1, 2.5, "4", null, Number.NaN]) {
      expect(readStartAnswer({ id: ID, profile_number: profileNumber }), String(profileNumber)).toEqual({ eventId: ID });
    }
    for (const profile of ["ceremony", 4]) {
      expect(readStartAnswer({ id: ID, profile }), `the caption style key ${String(profile)}`).toEqual({ eventId: ID });
    }
    for (const body of [null, "x", [], {}, { id: "" }, { id: 7, owner: { account: "a-fjordlys" } }]) {
      expect(readStartAnswer(body), JSON.stringify(body)).toBeNull();
    }
  });

  it("holds the answer for its own meeting only, until the next Start answer", () => {
    expect(accountStartFor(ID)).toBeNull();
    noteStartAnswer(ANSWER);
    expect(accountStartFor(ID)).toEqual({ owner: { account: "a-fjordlys", person: "17" }, profile: 4 });
    expect(accountStartFor(ID)).toBe(accountStartFor(ID));
    expect([accountStartFor(NEXT), accountStartFor(null)]).toEqual([null, null]);
    noteStartAnswer("not an answer");
    expect(accountStartFor(ID)).toEqual({ owner: { account: "a-fjordlys", person: "17" }, profile: 4 });
    noteStartAnswer({ id: NEXT, profile_number: 2 });
    expect([accountStartFor(ID), accountStartFor(NEXT)]).toEqual([null, { profile: 2 }]);
  });

  it("an answer with only the caption style (profile \"ceremony\") writes madeWith without a profile number", () => {
    noteStartAnswer({ id: ID, access: "acc-test", profile: "ceremony", owner: { account: "a-fjordlys" } });
    const platform = { service: "arvid-platform" as const };
    const source = { owner: { kind: "arvid-account" as const }, madeWith: { transcript: platform, summary: platform, pictures: platform } };
    const meta = JSON.parse(metadataToJson({ name: "x", ...stampOf(source, "0.1.7", { start: accountStartFor(ID), made: true }) }));
    expect(meta.madeWith).toEqual({ transcript: { service: "arvid-platform" }, summary: { service: "arvid-platform" }, pictures: { service: "arvid-platform" } });
    expect(meta.owner).toEqual({ kind: "arvid-account", account: "a-fjordlys" });
  });

  it("useAccountStart follows the held answer for the meeting it is given", () => {
    const { result, rerender } = renderHook(({ id }: { id: string | null }) => useAccountStart(id), { initialProps: { id: ID } });
    expect(result.current).toBeNull();
    act(() => { noteStartAnswer(ANSWER); });
    expect(result.current).toEqual({ owner: { account: "a-fjordlys", person: "17" }, profile: 4 });
    rerender({ id: null });
    expect(result.current).toBeNull();
  });
});
