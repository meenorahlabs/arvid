// @vitest-environment jsdom
// A person who leaves the Add page while it saves is not taken to the new meeting afterwards. Run only by vitest.open.config.ts.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
const settle = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

beforeEach(() => {
  noMicrophone();
  tauri.reset();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) { queueMicrotask(() => this.dispatchEvent(new Event("error"))); });
  URL.createObjectURL = () => "blob:1";
  URL.revokeObjectURL = () => {};
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

it("Add, then Home at once: the meeting is not opened over Home", async () => {
  tauri.platform.faults.create = ["hang"];
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /^Add a recording/ }));
  await settle();
  await act(async () => { fireEvent.change(document.querySelector('input[data-pick="all"]')!, { target: { files: [file("Memo.ogg")] } }); });
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  fireEvent.click(within(screen.getAllByRole("navigation")[0]).getByRole("button", { name: /Home/ }));
  await settle();
  expect(screen.queryByRole("heading", { name: "Meetings" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Home" })).toBeTruthy();
});
