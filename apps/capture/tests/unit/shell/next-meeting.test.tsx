// @vitest-environment jsdom
// Home's next meeting (src/shell/calendar/NextMeeting.tsx + useNextMeeting.ts): Rust's `calendar_next_meeting` answer
// shown as "Next · 10:30 · Teams", the title and, when the one-minute card is on, "Arvid asks when it starts"; a started
// one reads "Now" without that line. Nothing shows off macOS, without a meeting, on an answer of the wrong shape or a
// refused call. It asks again every minute and at each `calendar:status`, and stops when Home goes. Shell hands it to
// Home as `top`, above the cards. Made-up meetings only.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NextMeeting, startTime } from "@/shell/calendar/NextMeeting";
import { NEXT_MEETING_COMMAND, NEXT_MEETING_POLL_MS, readNext, type NextDeps } from "@/shell/calendar/useNextMeeting";
import { CALENDAR_STATUS_EVENT } from "@/shell/calendar/useCalendar";
import { HomeView } from "@/shell/home/HomeView";
import { makeT } from "@/shell/services";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import type { ModuleDefinition } from "@/shell/contract";
import { stubShell } from "../../helpers/renderInShell";

const src = (rel: string) => fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../..", rel), "utf8");
const START = Math.floor(new Date(2026, 11, 15, 10, 30).getTime() / 1000);
const meeting = (over: Record<string, unknown> = {}) => ({ title: "Weekly sync with Acme", start: START, end: START + 1800, kind: "teams", running: false, ...over });
const view = (over: Record<string, unknown> = {}) => ({ supported: true, asks: true, next: meeting(), ...over });

function fake(answer: () => unknown) {
  const handlers: (() => void)[] = [];
  const unlisten = vi.fn();
  const deps = {
    invoke: vi.fn(async (_cmd: string) => answer()),
    listen: vi.fn(async (_event: string, h: () => void) => { handlers.push(h); return unlisten; }),
  } satisfies NextDeps;
  return { deps, status: () => handlers.forEach((h) => h()), unlisten };
}
const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
};
async function show(deps: NextDeps, locale: "en" | "nb" = "en") {
  const r = render(<NextMeeting t={makeT("en")} locale={locale} deps={deps} />);
  await flush();
  return r;
}
const card = () => screen.queryByRole("region", { name: "Next meeting" });

beforeEach(() => { vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Home's next meeting", () => {
  it("shows when, the kind of call, the title and that Arvid asks", async () => {
    const f = fake(() => view());
    await show(f.deps);
    expect(f.deps.invoke).toHaveBeenCalledWith(NEXT_MEETING_COMMAND);
    expect(card()!.textContent).toBe("Next · 10:30 · TeamsWeekly sync with AcmeArvid asks when it starts");
  });

  it("a started meeting reads Now, without the asks line; with the card off there is no asks line", async () => {
    await show(fake(() => view({ next: meeting({ running: true, kind: "meet" }) })).deps);
    expect(card()!.textContent).toBe("Now · 10:30 · Google MeetWeekly sync with Acme");
    cleanup();
    await show(fake(() => view({ asks: false })).deps);
    expect(card()!.textContent).not.toContain("Arvid asks");
  });

  it("an empty title reads as a meeting without a title; an unknown kind as a video call", async () => {
    await show(fake(() => view({ next: meeting({ title: "", kind: "jitsi" }) })).deps);
    expect(card()!.textContent).toBe("Next · 10:30 · Video callMeeting without a titleArvid asks when it starts");
  });

  it("shows nothing off macOS, without a meeting, on a wrong answer or a refused call", async () => {
    for (const answer of [() => view({ supported: false }), () => view({ next: null }), () => undefined, () => ({ supported: true, asks: true, next: { title: 3 } }), () => { throw new Error("no"); }]) {
      await show(fake(answer).deps);
      expect(card()).toBeNull();
      cleanup();
    }
  });

  it("asks again every minute and at each calendar:status, and stops when Home goes", async () => {
    let answer: unknown = view({ next: null });
    const f = fake(() => answer);
    const { unmount } = await show(f.deps);
    expect(f.deps.listen).toHaveBeenCalledWith(CALENDAR_STATUS_EVENT, expect.any(Function));
    expect(card()).toBeNull();
    answer = view();
    await act(async () => { vi.advanceTimersByTime(NEXT_MEETING_POLL_MS); });
    await flush();
    expect(card()).not.toBeNull();
    answer = view({ next: null });
    await act(async () => { f.status(); });
    await flush();
    expect(card()).toBeNull();
    expect(f.deps.invoke).toHaveBeenCalledTimes(3);
    unmount();
    expect(f.unlisten).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(NEXT_MEETING_POLL_MS * 3); });
    expect(f.deps.invoke).toHaveBeenCalledTimes(3);
  });

  it("the time is the wall clock's, 24-hour, in the app's language", () => {
    expect(startTime(Date.UTC(2026, 11, 15, 14, 5) / 1000, "en", "UTC")).toBe("14:05");
    expect(startTime(Date.UTC(2026, 11, 15, 14, 5) / 1000, "nb", "UTC")).toBe("14:05");
  });

  it("reads only the answer's shape", () => {
    expect(readNext(view())).toEqual(view());
    expect(readNext({ supported: false, asks: false, next: null })).toEqual({ supported: false, asks: false, next: null });
    expect(readNext({ supported: true })).toBeNull();
    expect(readNext(null)).toBeNull();
    expect(readNext({ supported: true, asks: true, next: { ...meeting(), attendees: ["ann@example.com"] } })).toEqual(view());
  });
});

describe("where it sits", () => {
  it("Home places `top` above the cards", () => {
    const withCard = { id: "x", title: "X", icon: () => null, View: () => null, home: { cards: [{ id: "c", Component: () => <div>card</div> }] } } as unknown as ModuleDefinition;
    render(<HomeView modules={[withCard]} navigate={() => {}} servicesFor={() => stubShell()} t={makeT("en")} onOpenPlugin={() => {}} top={<p data-testid="top">top</p>} />);
    const cards = document.querySelector('[data-slot="home-cards"]')!;
    expect(screen.getByTestId("top").compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Shell hands Home the next meeting; Rust registers the command the hook names", () => {
    expect(src("src/shell/Shell.tsx")).toContain("<NextMeeting t={t} locale={locale} /></>}");
    expect(NEXT_MEETING_COMMAND).toBe("calendar_next_meeting");
    expect(src("src-tauri/src/lib.rs")).toContain("calendar::calendar_next_meeting,");
  });

  it("every word has its Norwegian", () => {
    const keys = Object.keys(en).filter((k) => k.startsWith("shell.home.next.")) as (keyof typeof en)[];
    expect(keys.length).toBe(10);
    for (const k of keys) expect(nb[k as keyof typeof nb], k).toBeTruthy();
    expect(nb["shell.home.next.at"]).toBe("Neste · {time} · {kind}");
  });
});
