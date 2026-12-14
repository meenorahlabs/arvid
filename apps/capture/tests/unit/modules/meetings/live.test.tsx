// @vitest-environment jsdom
// "In progress" in the Meetings list (Ruling 5) over the fake client and the shell's meeting bus: only the row whose id
// is the bus's current folderName and whose `ended` is false carries the word; a row the bus names that is ended, and
// every row the bus does not name, carry none; the word comes and goes with the bus without a new list request; a
// screen opened mid-meeting shows it at once (the bus is read first, then followed); leaving the screen ends its
// subscription.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, within } from "@testing-library/react";
import type { MeetingRef, MeetingService } from "@/shell/contract";
import { createMeetingBus } from "@/shell/meeting";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { fakeIndex, row } from "./fakeIndex";

const LIVE = "weekly-with-acme_2026-11-30_090000";
const CUT = "customer-call-fjordlys_2026-11-27_085531";
const ref = (folderName: string): MeetingRef => ({ eventId: "ev-1", folderName, startedAt: "2026-11-30T08:00:00.000Z", assistEnabled: false });

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

let f: ReturnType<typeof fakeIndex>;
let bus: MeetingService;
let subscribed: number;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
  f.answers.list = () => ({
    meetings: [
      row({ id: LIVE, title: "Being recorded", length_s: null, ended: false }),
      row({ id: CUT, title: "Cut off", length_s: null, ended: false }),
      row({ id: "planning-day_2026-11-26_125415", title: "Finished" }),
    ],
    total: 3,
  });
  const real = createMeetingBus();
  subscribed = 0;
  bus = {
    ...real,
    subscribeCurrent: (handler) => {
      subscribed += 1;
      const off = real.subscribeCurrent(handler);
      return () => { subscribed -= 1; off(); };
    },
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function mount() {
  renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} />, { shell: stubShell({ meeting: bus }) });
  await flush();
}
const rowText = (title: string) =>
  within(screen.getByRole("list", { name: "Meeting list" })).getAllByRole("listitem").find((li) => li.textContent?.includes(title))?.textContent ?? "";
async function say(r: MeetingRef | null) {
  await act(async () => { bus.setCurrent(r); });
  await flush();
}

describe("In progress", () => {
  it("only on the row the bus names as being recorded now; a row without an end that Arvid is not recording has none", async () => {
    await mount();
    await say(ref(LIVE));
    expect(rowText("Being recorded")).toContain("In progress");
    expect(rowText("Being recorded")).toContain("—");
    expect(rowText("Cut off")).not.toContain("In progress");
    expect(rowText("Cut off")).toContain("—");
    expect(rowText("Finished")).not.toContain("In progress");
  });

  it("the bus still naming a meeting whose row is ended shows no word", async () => {
    f.answers.list = () => ({ meetings: [row({ id: LIVE, title: "Stopped", length_s: 600, ended: true })], total: 1 });
    await mount();
    await say(ref(LIVE));
    expect(rowText("Stopped")).toContain("10 min");
    expect(rowText("Stopped")).not.toContain("In progress");
  });

  it("comes with the bus and goes when the bus goes null, without asking the list again", async () => {
    await mount();
    expect(rowText("Being recorded")).not.toContain("In progress");
    await say(ref(LIVE));
    expect(rowText("Being recorded")).toContain("In progress");
    await say(null);
    expect(rowText("Being recorded")).not.toContain("In progress");
    expect(f.client.list).toHaveBeenCalledTimes(1);
  });

  it("a screen opened mid-meeting shows it at once", async () => {
    bus.setCurrent(ref(LIVE));
    await mount();
    expect(rowText("Being recorded")).toContain("In progress");
    expect(rowText("Cut off")).not.toContain("In progress");
  });

  it("leaving the screen ends its subscription to the bus", async () => {
    await mount();
    expect(subscribed).toBeGreaterThan(0);
    cleanup();
    expect(subscribed).toBe(0);
  });
});
