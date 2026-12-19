// @vitest-environment jsdom
// Team or Private for a meeting started in the open build, in the whole app: the line beside Start shows the company's
// choice only while team meetings are connected, the meeting-detected card is told the same choice and its pick is the
// box's, a change on the recording screen or in the floating panel goes into meeting.json from that moment, and a
// meeting keeps its choice when the connection is lost while it runs, its line kept so it can still be made Private.
// Fakes for the Rust side, the sound and the filesystem as meeting-stamp.open-test.tsx. Run only by
// vitest.open.config.ts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act, fireEvent, waitFor, within } from "@testing-library/react";

const fakes = vi.hoisted(() => ({
  writes: [] as Array<{ path: string; content: string }>,
  handlers: new Map<string, Set<(e: { payload: unknown }) => void>>(),
  sent: [] as unknown[][],
  answers: {} as Record<string, unknown>,
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeTextFile: vi.fn(async (path: string, content: string) => { fakes.writes.push({ path, content }); }),
  writeFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  readFile: vi.fn(async () => { throw new Error("no draft"); }),
}));
vi.mock("@tauri-apps/api/path", () => ({ documentDir: vi.fn(async () => "/d/") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, h: (e: { payload: unknown }) => void) => {
    const set = fakes.handlers.get(name) ?? new Set();
    set.add(h);
    fakes.handlers.set(name, set);
    return () => { set.delete(h); };
  }),
  emit: vi.fn(async () => {}),
  emitTo: vi.fn(async (...args: unknown[]) => { fakes.sent.push(args); }),
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.1.7") }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: vi.fn(async (cmd: string) => (cmd === "ai_summarize" ? "Et kort sammendrag av møtet." : fakes.answers[cmd])),
}));
vi.mock("@/modules/capture/activity/direct/audioGraph", async (orig) => ({
  ...(await orig<typeof import("@/modules/capture/activity/direct/audioGraph")>()),
  buildAudioGraph: vi.fn(async () => ({ node: null, themNode: null, stop: vi.fn() })),
}));

import { MODULES } from "@/shell/registry";
import { Shell } from "@/shell/Shell";

const CONNECTED = { state: "connected", action: null, account: "kari@example.com", storage: "acmearvidmeetings", line: null, problem: null, newMeetings: "team", canDisconnect: true };
const LOST = { ...CONNECTED, state: "lost", line: "cannotReach", newMeetings: null };
const LINE = { name: "Who sees this meeting" };

Object.defineProperty(navigator, "mediaDevices", {
  configurable: true,
  value: {
    getUserMedia: vi.fn().mockRejectedValue(new Error("no perm")),
    enumerateDevices: vi.fn().mockResolvedValue([{ kind: "audioinput", deviceId: "d1", label: "Mic" }]),
  },
});
if (!HTMLElement.prototype.scrollTo) HTMLElement.prototype.scrollTo = () => {};

beforeEach(() => {
  fakes.writes.length = 0;
  fakes.handlers.clear();
  fakes.sent.length = 0;
  fakes.answers = {
    login_status_get: { supported: true, configured: true, status: "signedIn", name: "Kari", email: "kari@example.com", reason: null, lastError: null },
    ai_status_get: { ready: true, reason: null },
    storage_sync_status: { configured: false, signedIn: false, latched: null, account: null, container: null },
    team_status_get: CONNECTED,
  };
  localStorage.setItem("arvid-capture.yourLang", "no");
});
afterEach(() => { cleanup(); localStorage.clear(); });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const fire = (name: string, payload: unknown) => act(() => { for (const h of fakes.handlers.get(name) ?? []) h({ payload }); });
const say = (text: string) => fire("ai:live", { leg: "you", kind: "final", text });
const lastMeeting = () => {
  const w = fakes.writes.filter((x) => x.path.endsWith("/meeting.json")).at(-1);
  return w ? (JSON.parse(w.content) as Record<string, unknown>) : null;
};
const pressed = (scope: HTMLElement, name: string) =>
  within(within(scope).getByRole("group", LINE)).getByRole("button", { name }).getAttribute("aria-pressed");
const cardAnswer = () => fakes.sent.filter((s) => s[0] === "detect" && s[1] === "detect:line").at(-1)?.[2] as Record<string, unknown> | undefined;
const panelTeam = () => (fakes.sent.filter((s) => s[0] === "panel" && s[1] === "panel:snapshot").at(-1)?.[2] as { team?: unknown } | undefined)?.team;
/** The metadata writer waits about half a second after a change before it writes. */
const written = (v: string) => waitFor(() => expect(lastMeeting()?.visibility).toBe(v), { timeout: 3000 });

async function openBox() {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
  fireEvent.click(screen.getByRole("button", { name: "In the room" }));
  return screen.getByRole("dialog", { name: "Meeting setup" });
}

async function record(during?: () => Promise<void> | void) {
  const starts = screen.getAllByRole("button", { name: /start recording/i });
  fireEvent.click(starts[starts.length - 1]);
  await waitFor(() => expect(fakes.handlers.get("ai:live")?.size ?? 0).toBeGreaterThan(0));
  await settle();
  await say("Hei, velkommen.");
  await during?.();
  await say("Vi starter med status.");
  await settle();
  fireEvent.click(screen.getAllByRole("button", { name: /^stop$/i })[0]);
  await waitFor(() => expect(fakes.writes.some((w) => w.path.endsWith("/summary_no.txt"))).toBe(true), { timeout: 5000 });
  await settle();
}

describe("Team or Private for a new meeting", () => {
  it("beside Start, while connected: the company's choice is pressed with its sentence, and the meeting is written so", async () => {
    const box = await openBox();
    expect(pressed(box, "Team")).toBe("true");
    expect(pressed(box, "Private")).toBe("false");
    expect(within(box).getByText("Your colleagues can read it after the meeting.")).toBeTruthy();
    await record();
    expect(lastMeeting()?.visibility).toBe("team");
  });

  it("the card is told the choice while connected, and a pick on the card is the box's choice", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    await fire("detect:line-wanted", { key: "us.zoom.xos", online: true });
    expect(cardAnswer()).toMatchObject({ key: "us.zoom.xos", team: "team" });
    await fire("detect:visibility", { key: "us.zoom.xos", visibility: "private" });
    await fire("detect:visibility", { key: "an.old.card", visibility: "team" });
    await fire("detect:visibility", { key: "us.zoom.xos", visibility: "Team" });
    fireEvent.click(screen.getByRole("button", { name: /start meeting/i }));
    fireEvent.click(screen.getByRole("button", { name: "In the room" }));
    expect(pressed(screen.getByRole("dialog", { name: "Meeting setup" }), "Private")).toBe("true");
    await record();
    expect(lastMeeting()?.visibility).toBe("private");
  });

  it("a company whose file starts meetings Private has Private pressed, and Team pressed in the box writes a team meeting", async () => {
    fakes.answers.team_status_get = { ...CONNECTED, newMeetings: "private" };
    const box = await openBox();
    expect(pressed(box, "Private")).toBe("true");
    expect(within(box).getByText("Only you can read it. It stays on this computer.")).toBeTruthy();
    fireEvent.click(within(within(box).getByRole("group", LINE)).getByRole("button", { name: "Team" }));
    expect(pressed(box, "Team")).toBe("true");
    await record();
    expect(lastMeeting()?.visibility).toBe("team");
  });

  it("nothing about Team or Private, and no choice for the card, while team meetings are off, not connected or lost", async () => {
    const off = { ...CONNECTED, state: "off", account: null, storage: null, newMeetings: null };
    for (const view of [off, { ...off, state: "notConnected", action: "connect" }, LOST, undefined]) {
      const name = JSON.stringify(view) ?? "no answer";
      fakes.answers.team_status_get = view;
      fakes.sent.length = 0;
      const box = await openBox();
      expect(within(box).queryByRole("group", LINE), name).toBeNull();
      expect(screen.queryByRole("button", { name: "Private" }), name).toBeNull();
      await fire("detect:line-wanted", { key: "k", online: false });
      expect(Object.keys(cardAnswer() ?? {}), name).toEqual(["key", "line"]);
      cleanup();
      fakes.handlers.clear();
    }
  });

  it("a choice changed on the recording screen while the meeting runs is written from that moment", async () => {
    await openBox();
    await record(async () => {
      const line = screen.getByRole("group", LINE);
      expect(within(line).getByRole("button", { name: "Team" }).getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(within(line).getByRole("button", { name: "Private" }));
      await written("private");
    });
    expect(lastMeeting()?.visibility).toBe("private");
    expect(screen.queryByRole("group", LINE), "the line goes with the meeting").toBeNull();
  });

  it("a meeting keeps its choice when the connection is lost while it runs, and the line stays so it can still be made private", async () => {
    await openBox();
    await record(async () => {
      expect(screen.getByRole("group", LINE)).toBeTruthy();
      await fire("team:status", LOST);
      expect(within(screen.getByRole("group", LINE)).getByRole("button", { name: "Team" }).getAttribute("aria-pressed")).toBe("true");
    });
    expect(lastMeeting()?.visibility).toBe("team");
  });

  it("while the connection is lost a Team meeting can be made private, and then the line goes, so it cannot be made Team again", async () => {
    await openBox();
    await record(async () => {
      await fire("team:status", LOST);
      fireEvent.click(within(screen.getByRole("group", LINE)).getByRole("button", { name: "Private" }));
      await settle();
      expect(screen.queryByRole("group", LINE), "Team needs the connection").toBeNull();
      await written("private");
    });
    expect(lastMeeting()?.visibility).toBe("private");
  });

  it("the floating panel is sent the running meeting's choice, and a pick there is written from that moment", async () => {
    await openBox();
    await record(async () => {
      await fire("panel:ready", null);
      await waitFor(() => expect(panelTeam()).toBe("team"));
      await fire("panel:visibility", { visibility: "Team" });
      await fire("panel:visibility", { visibility: "private" });
      await waitFor(() => expect(panelTeam()).toBe("private"));
      await written("private");
    });
    expect(lastMeeting()?.visibility).toBe("private");
  });
});
