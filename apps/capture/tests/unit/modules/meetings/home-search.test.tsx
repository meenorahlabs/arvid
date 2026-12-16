// @vitest-environment jsdom
// The Meetings screen and what Home hands it: words searched for on Home (`search`, from `params.q`) go into the box
// as if typed and are searched; the same words asked again are a new ask (a new object), also after the person cleared
// the box; and the header's "Open meetings folder" calls the opener once. MeetingsView turns `params.q` into the ask.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MeetingsScreen } from "@/modules/meetings/views/MeetingsScreen";
import { renderInShell } from "../../../helpers/renderInShell";
import { fakeIndex } from "./fakeIndex";

const flush = async () => {
  for (let i = 0; i < 3; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const wait = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await flush();
};

let f: ReturnType<typeof fakeIndex>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  f = fakeIndex();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const box = () => screen.getByRole("searchbox", { name: "Search meetings" }) as HTMLInputElement;
const searched = () => f.client.search.mock.calls.map((c: unknown[]) => (c[0] as { q: string }).q);

describe("the Meetings screen, asked from Home", () => {
  it("puts the words in the box and searches them; the same words again are a new ask", async () => {
    const ui = (search: { q: string } | null) => <MeetingsScreen client={f.client} openFolder={() => {}} openPluginPage={() => {}} search={search} />;
    const { rerender } = renderInShell(ui({ q: "pricing" }));
    await wait(300);
    expect(box().value).toBe("pricing");
    expect(searched()).toEqual(["pricing"]);
    await act(async () => { fireEvent.change(box(), { target: { value: "" } }); });
    await wait(300);
    rerender(ui({ q: "pricing" }));
    await wait(300);
    expect(box().value).toBe("pricing");
    expect(searched()).toEqual(["pricing", "pricing"]);
  });

  it("with no words asked for, the box stays empty and the list shows", async () => {
    renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} openPluginPage={() => {}} search={null} />);
    await wait(300);
    expect(box().value).toBe("");
    expect(f.client.search).not.toHaveBeenCalled();
  });

  it("the header's Open meetings folder calls the opener once", async () => {
    const openMeetingsFolder = vi.fn();
    renderInShell(<MeetingsScreen client={f.client} openFolder={() => {}} openMeetingsFolder={openMeetingsFolder} openPluginPage={() => {}} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Open meetings folder" }));
    expect(openMeetingsFolder).toHaveBeenCalledTimes(1);
  });

  it("MeetingsView hands the screen params.q as the ask, and the real folder opener", () => {
    const view = fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../src/modules/meetings/views/MeetingsView.tsx"), "utf8");
    expect(view).toContain("params?.q ? { q: params.q } : null");
    expect(view).toContain("search={search}");
    expect(view).toContain("openMeetingsFolder={() => void openMeetingsFolder()}");
  });
});
