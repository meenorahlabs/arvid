// @vitest-environment jsdom
// The line left of Start, "Not connected. Open Settings", in the whole open app. The open build asks Rust whether a
// meeting can start (`ai_status_get`) at launch and after each sign-in event; until the answer has come the line says
// nothing, so it never flashes at launch. Run only by vitest.open.config.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { settle } from "../helpers/languages";
import { SilentEventSource, noMicrophone, tauri } from "../helpers/openTauri";

const service = vi.hoisted(() => ({ answer: {} as unknown }));
vi.mock("@tauri-apps/plugin-fs", async () => (await import("../helpers/openTauri")).fs);
vi.mock("@tauri-apps/api/path", async () => (await import("../helpers/openTauri")).path);
vi.mock("@tauri-apps/plugin-opener", async () => (await import("../helpers/openTauri")).opener);
vi.mock("@tauri-apps/plugin-http", async () => (await import("../helpers/openTauri")).http);
vi.mock("@tauri-apps/api/event", async () => (await import("../helpers/openTauri")).event);
vi.mock("@tauri-apps/api/core", async () => {
  const { core } = await import("../helpers/openTauri");
  return { ...core, invoke: async (cmd: string, args?: never) => (cmd === "ai_status_get" ? service.answer : core.invoke(cmd, args)) };
});
vi.mock("@tauri-apps/api/app", async () => (await import("../helpers/openTauri")).app);

import { Shell } from "@/shell/Shell";
import { MODULES } from "@/shell/registry";

vi.stubGlobal("EventSource", SilentEventSource);
const NOT_READY = { ready: false, reason: "Sign in in Settings to use AI", account: false, languages: null };
const line = () => screen.queryByText("Not connected.");
const open = async () => { render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />); await settle(); };

beforeEach(() => { noMicrophone(); tauri.reset(); localStorage.clear(); });
afterEach(() => { cleanup(); localStorage.clear(); });

describe("the not-ready line (open build)", () => {
  it("says nothing while Rust has not answered", async () => {
    service.answer = new Promise(() => {});
    await open();
    expect(line()).toBeNull();
  });

  it("says Not connected, with Open Settings, once the answer says not ready", async () => {
    let answer: (v: unknown) => void = () => {};
    service.answer = new Promise((res) => { answer = res; });
    await open();
    expect(line()).toBeNull();
    await act(async () => { answer(NOT_READY); });
    await settle();
    expect(line()).not.toBeNull();
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeTruthy();
  });

  it("says nothing when the answer says ready", async () => {
    service.answer = { ready: true, reason: null, account: true, languages: null };
    await open();
    expect(line()).toBeNull();
  });

  it("Open Settings opens Settings on Account, also after another section was shown last", async () => {
    service.answer = NOT_READY;
    await open();
    tauri.emit("menu:settings");
    await settle();
    const settings = screen.getByRole("dialog", { name: "Settings" });
    await act(async () => { within(settings).getByRole("tab", { name: "Language" }).click(); });
    await act(async () => { within(settings).getByRole("button", { name: "Done" }).click(); });
    await settle();
    await act(async () => { screen.getByRole("button", { name: "Open Settings" }).click(); });
    await settle();
    const tab = within(screen.getByRole("dialog", { name: "Settings" })).getByRole("tab", { name: "Account" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
  });
});
