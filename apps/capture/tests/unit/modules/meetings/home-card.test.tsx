// @vitest-environment jsdom
// Home's Meetings card (views/HomeCard.tsx): the latest five meetings over the index client, a row opening its meeting
// on the Meetings screen, Enter in the search box opening the screen with the words, and "All meetings". With the index
// off it says where meetings are kept and how to turn the index on; with no meeting yet it says where they will land;
// an index that does not answer says so. It asks again when a scan ends and when the switch changes. The Meetings module
// declares it on Home, and Capture's old "Open meetings folder" card is gone. Made-up meetings only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { HOME_LATEST, HomeCard } from "@/modules/meetings/views/HomeCard";
import { MeetingsHomeCard, MeetingsTeamHomeCard } from "@/modules/meetings/views/MeetingsView";
import { meetings } from "@/modules/meetings";
import { capture } from "@/modules/capture";
import { CAPTURE_ROOT, EVENTS_DIR } from "@/modules/capture/storage";
import { MEETINGS_ROOT } from "@/modules/meetings/lib/root";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { renderInShell, stubShell } from "../../../helpers/renderInShell";
import { ERR, FJORDLYS, FJORDLYS_ID, WEEKLY, fakeIndex } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
};

let f: ReturnType<typeof fakeIndex>;
beforeEach(() => { f = fakeIndex(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function mount() {
  const navigate = vi.fn();
  const openSettings = vi.fn();
  renderInShell(<HomeCard client={f.client} />, { shell: stubShell({ navigate, openSettings }) });
  await flush();
  return { navigate, openSettings };
}
const card = () => screen.getByRole("region", { name: "Recent meetings" });
const box = () => within(card()).getByRole("searchbox", { name: "Search what was said in your meetings" });

describe("Home's Meetings card", () => {
  it("lists the latest meetings, asking the index for five", async () => {
    await mount();
    expect(f.client.list).toHaveBeenCalledWith({ limit: HOME_LATEST });
    expect(HOME_LATEST).toBe(5);
    const rows = within(card()).getAllByRole("listitem").map((li) => li.querySelector("span")!.textContent);
    expect(rows).toEqual(["Customer call Fjordlys", "Weekly with Acme"]);
    expect(within(card()).queryByText(/Showing/)).toBeNull();
  });

  it("a row opens its meeting on the Meetings screen", async () => {
    const { navigate } = await mount();
    fireEvent.click(within(card()).getByRole("button", { name: /Customer call Fjordlys/ }));
    expect(navigate).toHaveBeenCalledWith({ module: "meetings", params: { id: FJORDLYS_ID } });
  });

  it("Enter in the box opens the Meetings screen with the words; an empty box opens nothing", async () => {
    const { navigate } = await mount();
    fireEvent.submit(box());
    fireEvent.change(box(), { target: { value: "   " } });
    fireEvent.submit(box());
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.change(box(), { target: { value: "  pricing  " } });
    fireEvent.submit(box());
    expect(navigate).toHaveBeenCalledWith({ module: "meetings", params: { q: "pricing" } });
  });

  it("All meetings opens the Meetings screen", async () => {
    const { navigate } = await mount();
    fireEvent.click(within(card()).getByRole("button", { name: "All meetings →" }));
    expect(navigate).toHaveBeenCalledWith({ module: "meetings" });
  });

  it("with the index off: says so, where meetings are kept, and opens Settings", async () => {
    f.off();
    const { openSettings } = await mount();
    expect(within(card()).getByText(/Search is off\. Turn on Index my meetings in Settings/)).toBeTruthy();
    expect(within(card()).getByText(`Your meetings are saved in the ${MEETINGS_ROOT} folder in Documents.`)).toBeTruthy();
    expect(within(card()).queryByRole("searchbox")).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "Open Settings" }));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(openSettings).toHaveBeenCalledWith("meetings");
  });

  it("with no meeting yet: says so and where they will land, with no search box", async () => {
    f.answers.list = () => ({ meetings: [], total: 0 });
    await mount();
    expect(within(card()).getByText("No meetings yet. When you record one, it shows up here.")).toBeTruthy();
    expect(within(card()).getByText(`Your meetings are saved in the ${MEETINGS_ROOT} folder in Documents.`)).toBeTruthy();
    expect(within(card()).queryByRole("searchbox")).toBeNull();
  });

  it("an index that does not answer says so; one that restarts keeps what shows", async () => {
    f.fail("list", ERR.unavailable);
    await mount();
    expect(within(card()).getByText(en["meetings.state.unavailable"])).toBeTruthy();
    cleanup();
    f.restore("list");
    await mount();
    f.fail("list", ERR.restarting);
    await act(async () => { f.progress({ done: 1, total: 1 }); });
    await flush();
    expect(within(card()).getAllByRole("listitem")).toHaveLength(2);
  });

  it("an answer that is not a list reads as a failure, never a broken Home", async () => {
    f.answers.list = () => undefined;
    await mount();
    expect(within(card()).getByText(en["meetings.state.failed"])).toBeTruthy();
  });

  it("asks again when a scan ends, not while it runs, and when the switch changes", async () => {
    await mount();
    f.client.list.mockClear();
    await act(async () => { f.progress({ done: 1, total: 3 }); });
    expect(f.client.list).not.toHaveBeenCalled();
    f.answers.list = () => ({ meetings: [WEEKLY], total: 1 });
    await act(async () => { f.progress({ done: 3, total: 3 }); });
    await flush();
    expect(f.client.list).toHaveBeenCalledTimes(1);
    expect(within(card()).getAllByRole("listitem")).toHaveLength(1);
    f.off();
    await act(async () => { f.switched(false); });
    await flush();
    expect(within(card()).getByRole("button", { name: "Open Settings" })).toBeTruthy();
  });

  it("stops listening when it goes", async () => {
    const { unmount } = renderInShell(<HomeCard client={f.client} />);
    await flush();
    unmount();
    expect(f.unlistened).toHaveBeenCalledTimes(1);
    expect(f.switches.size).toBe(0);
  });
});

describe("who declares it", () => {
  it("the Meetings module puts the card on Home, over the real client", () => {
    expect(meetings.home?.cards?.map((c) => c.id)).toEqual(["recent", "team"]);
    expect(meetings.home?.cards?.[0].Component).toBe(MeetingsHomeCard);
    expect(meetings.home?.cards?.[1].Component, "the team's card comes after Recent meetings, apart from it").toBe(MeetingsTeamHomeCard);
    expect(meetings.home?.primaryAction).toBeUndefined();
  });

  it("Capture no longer has a card that opens the folder, and still names its meetings folder for Settings", () => {
    expect(capture.home?.cards?.map((c) => c.id)).toEqual(["current-meeting", "last-meeting", "processing"]);
    expect(capture.storage).toEqual({ root: CAPTURE_ROOT, meetings: EVENTS_DIR });
  });

  it("every word of the card has its Norwegian", () => {
    for (const key of ["meetings.home.title", "meetings.home.search", "meetings.home.all", "meetings.home.where", "meetings.home.empty", "meetings.home.off", "meetings.openFolder"] as const) {
      expect(nb[key], key).toBeTruthy();
      expect(nb[key], key).not.toBe(en[key]);
    }
    expect(nb["meetings.home.where"]).toContain("{folder}");
  });
});
