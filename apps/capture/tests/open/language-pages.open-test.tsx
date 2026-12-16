// @vitest-environment jsdom
// The box of a meeting and the page for a recording share one set of languages, in the whole open app: a language found on
// one is a button on the other, and none takes a button that is pressed on the other. Run only by vitest.open.config.ts.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { file } from "../helpers/addFakes";
import { findLang, langButtons, pressLang, pressed } from "../helpers/languages";
import { SilentEventSource, noMicrophone, tauri } from "../helpers/openTauri";

vi.mock("@tauri-apps/plugin-fs", async () => (await import("../helpers/openTauri")).fs);
vi.mock("@tauri-apps/api/path", async () => (await import("../helpers/openTauri")).path);
vi.mock("@tauri-apps/plugin-opener", async () => (await import("../helpers/openTauri")).opener);
vi.mock("@tauri-apps/plugin-http", async () => (await import("../helpers/openTauri")).http);
vi.mock("@tauri-apps/api/event", async () => (await import("../helpers/openTauri")).event);
vi.mock("@tauri-apps/api/core", async () => (await import("../helpers/openTauri")).core);
vi.mock("@tauri-apps/api/app", async () => (await import("../helpers/openTauri")).app);
vi.mock("@arvid/core/hooks/useRelayConnection", async () => (await import("../helpers/openTauri")).relay);

import { APP_LANGUAGES } from "@/modules/capture/lib/languages";
import { Shell } from "@/shell/Shell";
import { MODULES } from "@/shell/registry";

vi.stubGlobal("EventSource", SilentEventSource);
const NEW = APP_LANGUAGES[6];
const ADDED = "Language in the recording";
const settle = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await settle(); };
const menu = async (name: RegExp) => { fireEvent.click(within(screen.getAllByRole("navigation")[0]).getByRole("button", { name })); await settle(); };
const langs = () => JSON.parse(localStorage.getItem("arvid-capture.langs")!);
async function choose(name: string) {
  await act(async () => { fireEvent.change(document.querySelector('input[data-pick="all"]')!, { target: { files: [file(name)] } }); });
  await settle();
}
async function open() {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
}
/** The box of a meeting, with a call picked. */
async function box() { await press("Start meeting"); await press("Online call"); }

beforeEach(() => {
  noMicrophone();
  tauri.reset();
  tauri.indexOn = false;
  localStorage.clear();
  localStorage.setItem("arvid-capture.yourLang", "no");
  localStorage.setItem("arvid-capture.langs", JSON.stringify({ buttons: ["no", "en", "de"], used: ["en", "no", "de", "no", "en", "en"] }));
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) { queueMicrotask(() => this.dispatchEvent(new Event("error"))); });
  URL.createObjectURL = () => "blob:1";
  URL.revokeObjectURL = () => {};
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

it("what is found on one page is a button on the other, and what is pressed on the other is never taken", async () => {
  await open();
  await box();
  pressLang("They speak", "German");
  await press("Start meeting");
  await press(/^Add a recording/);
  await choose("Memo.ogg");
  expect([langButtons(ADDED), pressed(ADDED)]).toEqual([["Norwegian", "English", "German"], ["Norwegian"]]);
  findLang(ADDED, NEW.name);
  expect(langButtons(ADDED), "German is the least used, but it is pressed in the box; so is Norwegian").toEqual(["Norwegian", NEW.name, "German"]);
  await press("Back to Meeting");
  await press("Start meeting");
  expect([langButtons("They speak"), pressed("You speak"), pressed("They speak")]).toEqual([["Norwegian", NEW.name, "German"], ["Norwegian"], ["German"]]);
  findLang("They speak", "Danish");
  expect(langButtons("They speak"), "the recording's language stays").toEqual(["Norwegian", NEW.name, "Danish"]);
  await press(/^Add a recording/);
  expect(pressed(ADDED)).toEqual([NEW.name]);
});

it("an added recording counts for the buttons of both, in the language it was added with", async () => {
  tauri.platform.faults.create = ["hang"];
  await open();
  await press(/^Add a recording/);
  await choose("Memo.ogg");
  pressLang(ADDED, "German");
  await press("Add");
  await waitFor(() => expect(langs().used).toEqual(["en", "no", "de", "no", "en", "en", "de"]));
  expect(localStorage.getItem("arvid-capture.yourLang")).toBe("no");
});

it("Undo after Discard brings the recording's language back, pressed and seen, also when its button went meanwhile", async () => {
  await open();
  await press(/^Add a recording/);
  await choose("Memo.ogg");
  pressLang(ADDED, "German");
  await press("Discard");
  await menu(/^Meeting(?!s)/);
  await box();
  findLang("They speak", NEW.name);
  expect(langButtons("They speak")).toEqual(["Norwegian", "English", NEW.name]);
  await press(/^Add a recording/);
  await press("Undo");
  expect([langButtons(ADDED), pressed(ADDED)]).toEqual([["Norwegian", "English", NEW.name, "German"], ["German"]]);
});
