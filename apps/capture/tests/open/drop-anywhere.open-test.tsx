// @vitest-environment jsdom
// Dropping files on Arvid, in the whole open app: a sound file opens the page from any screen, nothing else does, a live
// meeting is left alone, and the window never goes to a dropped file. Run only by vitest.open.config.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SilentEventSource, noMicrophone, tauri } from "../helpers/openTauri";
import { file } from "../helpers/addFakes";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("../helpers/openTauri")).fs);
vi.mock("@tauri-apps/api/path", async () => (await import("../helpers/openTauri")).path);
vi.mock("@tauri-apps/plugin-opener", async () => (await import("../helpers/openTauri")).opener);
vi.mock("@tauri-apps/plugin-http", async () => (await import("../helpers/openTauri")).http);
vi.mock("@tauri-apps/api/event", async () => (await import("../helpers/openTauri")).event);
vi.mock("@tauri-apps/api/core", async () => (await import("../helpers/openTauri")).core);
vi.mock("@tauri-apps/api/app", async () => (await import("../helpers/openTauri")).app);
vi.mock("@arvid/core/hooks/useRelayConnection", async () => (await import("../helpers/openTauri")).relay);

import { Shell } from "@/shell/Shell";
import { MODULES } from "@/shell/registry";

vi.stubGlobal("EventSource", SilentEventSource);
const settle = async () => { for (let i = 0; i < 12; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const onPage = () => screen.queryByRole("heading", { name: "Add a recording" }) !== null;
/** Drags files over `target` and drops them; says whether the window's own handling was stopped each time. */
async function drop(files: File[], target: Element = document.body) {
  const stopped: boolean[] = [];
  for (const type of ["dragenter", "dragover", "drop"]) {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: { files, types: ["Files"], dropEffect: "none" } });
    await act(async () => { target.dispatchEvent(e); });
    stopped.push(e.defaultPrevented);
  }
  await settle();
  return stopped;
}

beforeEach(() => {
  noMicrophone();
  tauri.reset();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) { queueMicrotask(() => this.dispatchEvent(new Event("error"))); });
  URL.createObjectURL = () => "blob:1";
  URL.revokeObjectURL = () => {};
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

describe("dropping files on Arvid (open build)", () => {
  it("a sound file opens the page with it from Home, Meetings and Capture", async () => {
    for (const module of ["home", "meetings", "capture"]) {
      render(<Shell modules={MODULES} initialRoute={{ module }} />);
      await settle();
      expect(await drop([file("Memo.ogg")]), module).toEqual([true, true, true]);
      expect(onPage(), module).toBe(true);
      expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value, module).toBe("Memo");
      cleanup();
      tauri.reset();
    }
  });

  it("anything else on another screen does nothing, and the window never opens it", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "home" }} />);
    await settle();
    for (const name of ["photo.jpg", "call.mp4", "list.txt", "page.html"]) {
      expect(await drop([file(name)]), name).toEqual([true, true, true]);
      expect(onPage(), name).toBe(false);
    }
  });

  it("nothing happens while a live meeting is starting or runs, or where files are not offered", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "home" }} />);
    await settle();
    for (const state of ["connecting", "live"]) {
      tauri.relay!.set(state);
      await settle();
      expect(await drop([file("Memo.ogg")]), state).toEqual([true, true, true]);
      expect(onPage(), state).toBe(false);
    }
    cleanup();
    localStorage.clear();
    tauri.reset();
    tauri.platform.offer = { offered: false };
    render(<Shell modules={MODULES} initialRoute={{ module: "home" }} />);
    await settle();
    expect(await drop([file("Memo.ogg")])).toEqual([true, true, true]);
    expect(onPage()).toBe(false);
  });
});

describe("a live meeting (open build)", () => {
  it("a sound file dropped while a live meeting runs leaves the person where they are, and no draft behind", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "home" }} />);
    await settle();
    for (const state of ["connecting", "live"]) {
      tauri.relay!.set(state);
      await settle();
      const e = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "dataTransfer", { value: { files: [file("Memo.ogg")], types: ["Files"], dropEffect: "none" } });
      await act(async () => { document.body.dispatchEvent(e); });
      await settle();
      expect(screen.queryByRole("heading", { name: "Home" }), state).not.toBeNull();
      expect(tauri.calls("set_unsaved").at(-1), state).toEqual({ unsaved: false });
    }
  });
});
