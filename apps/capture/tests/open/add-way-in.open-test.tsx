// @vitest-environment jsdom
// The way to the page in the whole open app: the button beside Capture's setup and on Home, only where files are offered;
// Capture itself is as before; nothing is lost between the screens; where Add leads; a live meeting hides it all; quitting
// asks. Run only by vitest.open.config.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SilentEventSource, core, noMicrophone, tauri } from "../helpers/openTauri";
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
const settle = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const ADD = /^Add a recording/;
const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const press = async (name: string | RegExp) => { fireEvent.click(button(name)!); await settle(); };
const menu = async (name: RegExp) => { fireEvent.click(within(screen.getAllByRole("navigation")[0]).getByRole("button", { name })); await settle(); };
const onPage = () => screen.queryByRole("heading", { name: "Add a recording" }) !== null;
const onCapture = () => screen.queryByRole("textbox", { name: "Meeting title" }) !== null;
async function mount(module = "capture") {
  render(<Shell modules={MODULES} initialRoute={{ module }} />);
  await settle();
}
async function withFile() {
  await press(ADD);
  await act(async () => { fireEvent.change(document.querySelector('input[data-pick="all"]')!, { target: { files: [file("Memo.ogg")] } }); });
  await settle();
}

beforeEach(() => {
  noMicrophone();
  tauri.reset();
  localStorage.setItem("arvid-capture.yourLang", "no");
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  // The window can open nothing here, so the length is not known.
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) { queueMicrotask(() => this.dispatchEvent(new Event("error"))); });
  URL.createObjectURL = () => "blob:1";
  URL.revokeObjectURL = () => {};
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

describe("the way to the page (open build)", () => {
  it("is one button on Capture and on Home, and Capture keeps its Start with no lone Live tab", async () => {
    await mount();
    expect(onCapture()).toBe(true);
    expect([button(ADD) !== null, button("Start meeting") !== null, button("Live") !== null, button("Upload a file")]).toEqual([true, true, false, null]);
    await press(ADD);
    expect([onPage(), onCapture()]).toEqual([true, false]);
    await press("Back to Meeting");
    expect([onPage(), onCapture()]).toEqual([false, true]);
    await menu(/Home/);
    await press(ADD);
    expect(onPage()).toBe(true);
    await menu(/^Meeting(?!s)/);
    expect([onPage(), onCapture()], "the side menu opens Capture itself").toEqual([false, true]);
  });

  it("is not there when files are not offered, and not asked about without an account", async () => {
    tauri.platform.offer = { offered: false };
    await mount();
    expect([button(ADD), button("Start meeting") !== null]).toEqual([null, true]);
    await menu(/Home/);
    expect(button(ADD)).toBeNull();
  });

  it("stays without internet once Arvid knows", async () => {
    await mount();
    cleanup();
    tauri.platform.faults.offer = Array.from({ length: 20 }, () => "network" as const);
    await mount();
    expect(button(ADD)).not.toBeNull();
  });

  it("what is not added yet waits with a dot, on both buttons", async () => {
    await mount();
    await withFile();
    await menu(/^Meeting(?!s)/);
    expect(button(/Not added yet/)).not.toBeNull();
    await menu(/Home/);
    await press(/Not added yet/);
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Memo");
  });

  it("after Add the meeting is opened; with Index my meetings off the page stays, empty again, and lists the file", async () => {
    for (const on of [true, false]) {
      tauri.reset();
      tauri.indexOn = on;
      tauri.platform.faults.create = ["hang"];
      await mount();
      await withFile();
      await press("Add");
      await waitFor(() => expect(on ? !onPage() : button(/^Memo/) !== null).toBe(true));
      await settle();
      expect([onPage(), screen.queryByRole("heading", { name: "Meetings" }) !== null], String(on)).toEqual([!on, on]);
      if (!on) for (const words of ["Drop a recording of a meeting here", "Sending the recording, 0 %"]) expect(document.body.textContent).toContain(words);
      cleanup();
    }
  });

  it("a live meeting hides both buttons and shows Capture; afterwards the page does not come back by itself, and nothing is lost", async () => {
    await mount();
    await withFile();
    tauri.relay!.set("connecting");
    await settle();
    expect([onPage(), onCapture(), button(ADD)]).toEqual([false, true, null]);
    await menu(/Home/);
    expect(button(ADD)).toBeNull();
    tauri.relay!.set("disconnected");
    await menu(/^Meeting(?!s)/);
    expect(onPage()).toBe(false);
    await press(ADD);
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Memo");
  });
});

describe("quitting with something not added yet (open build)", () => {
  const QUESTION = "“Memo” is not added yet. If you quit now, what you wrote here is lost.";
  it("Rust is told, and the question has a way to stay and a way to quit", async () => {
    await mount();
    expect(tauri.calls("set_unsaved")).toEqual([{ unsaved: false }]);
    await withFile();
    expect(tauri.calls("set_unsaved").at(-1)).toEqual({ unsaved: true });
    tauri.emit("menu:quit");
    expect(screen.getByRole("dialog").textContent).toContain(QUESTION);
    expect(document.activeElement).toBe(button("Keep Arvid open"));
    await press("Keep Arvid open");
    expect([screen.queryByRole("dialog"), tauri.calls("quit_app").length]).toEqual([null, 0]);
    tauri.emit("menu:quit");
    await press("Quit");
    expect(tauri.calls("quit_app")).toHaveLength(1);
  });

  it("a running meeting and a draft are both named in the one question", async () => {
    await mount();
    await withFile();
    tauri.relay!.set("connecting");
    await settle();
    tauri.emit("menu:quit");
    const words = screen.getByRole("dialog").textContent;
    expect(words).toContain("Meeting is still running. End it and quit?");
    expect(words).toContain(QUESTION);
  });

  it("after Discard nothing asks", async () => {
    await mount();
    await withFile();
    await press("Discard");
    expect(tauri.calls("set_unsaved").at(-1)).toEqual({ unsaved: false });
  });
});

const notes = () => (screen.queryByRole("textbox", { name: "Notes" }) as HTMLTextAreaElement | null)?.value;

describe("what is not added yet stays in reach (open build)", () => {
  it("files are no longer offered while a draft waits: what was written stays in reach, and can be discarded", async () => {
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Add a recording/ }));
    await settle();
    await act(async () => { fireEvent.change(document.querySelector('input[data-pick="all"]')!, { target: { files: [file("Memo.ogg")] } }); });
    await settle();
    fireEvent.change(screen.getByRole("textbox", { name: "Notes" }), { target: { value: "Ask about May" } });
    tauri.platform.offer = { offered: false };
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(notes()).toBe("Ask about May");
    fireEvent.click(within(screen.getAllByRole("navigation")[0]).getByRole("button", { name: /Home/ }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Not added yet/ }));
    await settle();
    expect(notes()).toBe("Ask about May");
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await settle();
    expect(tauri.calls("set_unsaved").at(-1)).toEqual({ unsaved: false });
  });

  it("with the offer gone, the page and the buttons stay while Undo is in reach and go when it is not", async () => {
    await mount();
    await withFile();
    tauri.platform.offer = { offered: false };
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await settle();
    await press("Discard");
    expect(onPage()).toBe(true);
    expect(button("Undo")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(onPage()).toBe(false);
    expect(button(ADD)).toBeNull();
  });

  it("Rust did not hear that something is not added yet: it is told again at the next change", async () => {
    const real = core.invoke;
    let refuse = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(core, "invoke").mockImplementation(async (cmd: string, args?: never) => {
      const out = await real(cmd, args);
      if (cmd === "set_unsaved" && (args as unknown as { unsaved: boolean }).unsaved && refuse) { refuse = false; throw new Error("no"); }
      return out;
    });
    render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Add a recording/ }));
    await settle();
    await act(async () => { fireEvent.change(document.querySelector('input[data-pick="all"]')!, { target: { files: [file("Memo.ogg")] } }); });
    await settle();
    expect(refuse, "the first telling failed").toBe(false);
    const told = tauri.calls("set_unsaved").length;
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Memo 2" } });
    await settle();
    expect(tauri.calls("set_unsaved").slice(told)).toEqual([{ unsaved: true }]);
  });
});
