// @vitest-environment jsdom
// In the whole open app: the meeting-detected card asks main for its line and gets it, and its "Start meeting"
// (`shell:record-meeting`) opens the box with the choices in it. Run only by
// vitest.open.config.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { settle } from "../helpers/languages";
import { SilentEventSource, noMicrophone, tauri } from "../helpers/openTauri";

const service = vi.hoisted(() => ({ started: [] as Array<Record<string, unknown>>, sent: [] as unknown[][] }));
vi.mock("@tauri-apps/plugin-fs", async () => (await import("../helpers/openTauri")).fs);
vi.mock("@tauri-apps/api/path", async () => (await import("../helpers/openTauri")).path);
vi.mock("@tauri-apps/plugin-opener", async () => (await import("../helpers/openTauri")).opener);
vi.mock("@tauri-apps/plugin-http", async () => (await import("../helpers/openTauri")).http);
vi.mock("@tauri-apps/api/event", async () => {
  const { event } = await import("../helpers/openTauri");
  return { ...event, emitTo: async (...args: unknown[]) => { service.sent.push(args); } };
});
vi.mock("@tauri-apps/api/core", async () => {
  const { core } = await import("../helpers/openTauri");
  return { ...core, invoke: async (cmd: string, args?: never) => (cmd === "ai_status_get" ? { ready: true, reason: null, account: true, languages: null } : core.invoke(cmd, args)) };
});
vi.mock("@tauri-apps/api/app", async () => (await import("../helpers/openTauri")).app);
vi.mock("@arvid/core/hooks/useRelayConnection", async () => {
  const { relay } = await import("../helpers/openTauri");
  return { useRelayConnection: () => { const r = relay.useRelayConnection(); return { ...r, start: async (c: Record<string, unknown>) => { service.started.push(c); await r.start(); } }; } };
});

import { Shell } from "@/shell/Shell";
import { MODULES } from "@/shell/registry";

vi.stubGlobal("EventSource", SilentEventSource);
const save = (values: Record<string, string>) => { for (const [k, v] of Object.entries(values)) localStorage.setItem(`arvid-capture.${k}`, v); };
const boxOpen = () => screen.queryByRole("dialog", { name: "Meeting setup" }) !== null;
const lines = () => service.sent.filter((s) => s[1] === "detect:line");

async function home() {
  render(<Shell modules={MODULES} initialRoute={{ module: "home" }} />);
  await settle();
  await settle();
}

beforeEach(() => { noMicrophone(); tauri.reset(); localStorage.clear(); service.started.length = 0; service.sent.length = 0; });
afterEach(() => { cleanup(); localStorage.clear(); });

describe("the meeting-detected card, seen from main", () => {
  it("with last meeting's choices, the card gets its line and Start meeting opens the box with them; the box's Start records", async () => {
    save({ yourLang: "no", theirLang: "en", lastWhere: "online" });
    await home();
    tauri.emit("detect:line-wanted", { key: "us.zoom.xos", online: false });
    expect(lines()).toEqual([["detect", "detect:line", { key: "us.zoom.xos", line: "Online call · Norwegian ⇄ English" }]]);
    tauri.emit("shell:record-meeting");
    await settle();
    await waitFor(() => expect(boxOpen()).toBe(true));
    expect(service.started).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /start recording/i }));
    await waitFor(() => expect(service.started).toHaveLength(1));
  });

  it("without where the meeting is, the card gets no line and Start meeting opens the box", async () => {
    save({ yourLang: "no" });
    await home();
    tauri.emit("detect:line-wanted", { key: "k", online: false });
    expect(lines().at(-1)?.[2]).toEqual({ key: "k", line: null });
    tauri.emit("shell:record-meeting");
    await settle();
    await waitFor(() => expect(boxOpen()).toBe(true));
    expect(service.started).toHaveLength(0);
  });
});
