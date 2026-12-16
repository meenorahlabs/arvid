// @vitest-environment jsdom
// The languages in the box of a meeting, in the whole open app: the very first start, people who already use Arvid, a
// language found in Other…, what counts as used, the line at the top, the Enter that must never start a meeting, and a
// service whose answer comes or changes while the box is open. Run only by vitest.open.config.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { pressKey } from "../helpers/keys";
import { computerSpeaks, findLang, hits, langButtons, langField, other, pressLang, pressed, settle, typeLang } from "../helpers/languages";
import { SilentEventSource, noMicrophone, tauri } from "../helpers/openTauri";

const service = vi.hoisted(() => ({ answer: {} as unknown, started: [] as Array<Record<string, unknown>> }));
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
vi.mock("@arvid/core/hooks/useRelayConnection", async () => {
  const { relay } = await import("../helpers/openTauri");
  return { useRelayConnection: () => { const r = relay.useRelayConnection(); return { ...r, start: async (c: Record<string, unknown>) => { service.started.push(c); await r.start(); } }; } };
});

import { APP_LANGUAGES } from "@/modules/capture/lib/languages";
import { Shell } from "@/shell/Shell";
import { MODULES } from "@/shell/registry";

vi.stubGlobal("EventSource", SilentEventSource);
const NEW = APP_LANGUAGES[6];
const ACCOUNT = { ready: true, reason: null, account: true, languages: null };
const own = (...languages: string[]) => ({ ready: true, reason: null, account: false, languages });
const button = (name: string) => screen.getByRole("button", { name });
const line = () => document.querySelector<HTMLElement>('[data-slot="setup-summary"]')!;
const box = () => screen.queryByRole("dialog", { name: "Meeting setup" });
const start = () => within(box()!).getByRole("button", { name: "Start recording" }) as HTMLButtonElement;
const hint = () => document.getElementById(start().getAttribute("aria-describedby") ?? "")?.textContent ?? null;
const save = (values: Record<string, string>) => { for (const [k, v] of Object.entries(values)) localStorage.setItem(`arvid-capture.${k}`, v); };
const saved = (key: string) => localStorage.getItem(`arvid-capture.${key}`);
const langs = () => JSON.parse(saved("langs") ?? "null");
const languagesSaved = () => ["yourLang", "theirLang", "myLang", "langs"].map(saved);

async function open(where: "Online call" | "In the room" | null = "Online call") {
  render(<Shell modules={MODULES} initialRoute={{ module: "capture" }} />);
  await settle();
  fireEvent.click(line());
  if (where) fireEvent.click(button(where));
}
/** The service's answer changes, and the window asks again as it does when it gets the focus. */
async function answers(answer: unknown) { service.answer = answer; fireEvent.focus(window); await settle(); await settle(); }
const relay = async (state: string) => { tauri.relay!.set(state); await settle(); };

beforeEach(() => { noMicrophone(); tauri.reset(); localStorage.clear(); service.answer = ACCOUNT; service.started.length = 0; computerSpeaks("nb-NO", "en-US"); });
afterEach(() => { cleanup(); localStorage.clear(); });

describe("the very first time", () => {
  it("the buttons are the computer's languages and English, none is pressed, nothing is saved, and Start says what to pick", async () => {
    computerSpeaks("nb-NO", "de-DE", NEW.code);
    await open(null);
    expect([line().textContent, hint()]).toEqual(["Choose where and who speaks what", "Pick where the meeting is"]);
    fireEvent.click(button("Online call"));
    for (const row of ["You speak", "They speak"]) expect([langButtons(row), pressed(row)], row).toEqual([["Norwegian", "German", "English"], []]);
    expect([start().disabled, hint()]).toEqual([true, "Pick what you speak"]);
    expect(languagesSaved()).toEqual([null, null, null, null]);
    pressLang("You speak", "Norwegian");
    expect([start().disabled, hint(), line().textContent, saved("yourLang")]).toEqual([true, "Pick what they speak", "Choose where and who speaks what", "no"]);
    pressLang("They speak", "German");
    expect([start().disabled, hint(), line().textContent, saved("theirLang")]).toEqual([false, null, "Online call · Norwegian and German", "de"]);
    expect(document.activeElement).toBe(start());
  });

  it("in a room it waits for the one language, and what was pressed is pressed the next time, with the buttons where they were", async () => {
    computerSpeaks("en-US", "nb-NO");
    await open("In the room");
    expect([line().textContent, start().disabled, hint()]).toEqual(["Choose where and who speaks what", true, "Pick what you speak"]);
    pressLang("Language", "Norwegian");
    expect([line().textContent, start().disabled]).toEqual(["In the room · Norwegian", false]);
    cleanup();
    await open("In the room");
    expect([langButtons("Language"), pressed("Language"), start().disabled]).toEqual([["English", "Norwegian"], ["Norwegian"], false]);
    fireEvent.click(start());
    await waitFor(() => expect(service.started).toHaveLength(1));
    expect(service.started[0]).toMatchObject({ sourceLang: "no" });
    expect(service.started[0].sourceLanguages).toBeUndefined();
  });
});

describe("somebody who already uses Arvid", () => {
  it("keeps what they speak, pressed; what the other side spoke last is pressed too, marked as last time; opening saves nothing new", async () => {
    save({ yourLang: "no", theirLang: "de" });
    await open();
    expect([langButtons("You speak"), pressed("You speak"), pressed("They speak")]).toEqual([["Norwegian", "German", "English"], ["Norwegian"], ["German"]]);
    expect([line().textContent, hint(), start().disabled]).toEqual(["Online call · Norwegian and German", null, false]);
    expect(within(box()!).getByText("As last time")).toBeTruthy();
    expect(languagesSaved()).toEqual(["no", "de", null, null]);
  });

  it.each([
    ["nb", { yourLang: "nb" }, ["Norwegian"]],
    ["nn in the older key", { myLang: "nn" }, ["Norwegian"]],
    ["the newer key before the older", { yourLang: "da", myLang: "no" }, ["Danish"]],
    ["a value that is not on the list", { yourLang: "xx", myLang: "no" }, []],
    ["an empty value", { yourLang: "" }, []],
    ["a broken list of buttons", { yourLang: "sv", langs: "{\"buttons\":" }, ["Swedish"]],
  ])("%s", async (_what, values, want) => {
    save(values as Record<string, string>);
    const before = languagesSaved();
    await open("In the room");
    expect([pressed("Language"), start().disabled, hint()]).toEqual([want, want.length === 0, want.length === 0 ? "Pick what you speak" : null]);
    expect(languagesSaved()).toEqual(before);
    if (want.length === 0) return;
    fireEvent.click(start());
    await waitFor(() => expect(service.started[0]).toMatchObject({ sourceLang: APP_LANGUAGES.find((l) => l.name === want[0])!.code }));
  });
});

describe("a language found in Other…", () => {
  const LANGS = JSON.stringify({ buttons: ["no", "en", "de"], used: ["no", "en", "no", "de", "no", "en"] });

  it("takes the least used one's place in both rows, goes out with the meeting, counts once it is live, and is a button next time", async () => {
    save({ yourLang: "no", theirLang: "en", langs: LANGS });
    await open();
    findLang("They speak", NEW.name);
    for (const row of ["You speak", "They speak"]) expect(langButtons(row), row).toEqual(["Norwegian", "English", NEW.name]);
    expect([pressed("You speak"), pressed("They speak"), line().textContent]).toEqual([["Norwegian"], [NEW.name], `Online call · Norwegian and ${NEW.name}`]);
    expect([saved("yourLang"), saved("theirLang")], "plain codes, as an older Arvid reads them").toEqual(["no", NEW.code]);
    fireEvent.click(start());
    await waitFor(() => expect(service.started[0]).toMatchObject({ sourceLang: "no", sourceLanguages: { you: "no", them: NEW.code } }));
    expect(langs().used, "not live yet").toHaveLength(6);
    await relay("live");
    expect(langs()).toEqual({ buttons: ["no", "en", NEW.code], used: ["no", "en", "no", "de", "no", "en", "no", NEW.code] });
    await relay("reconnecting");
    await relay("live");
    expect(langs().used, "the same meeting counts once").toHaveLength(8);
    cleanup();
    await open();
    expect([langButtons("They speak"), pressed("You speak"), pressed("They speak")]).toEqual([["Norwegian", "English", NEW.name], ["Norwegian"], [NEW.name]]);
  });

  it("a start that never got live counts nothing, and the choices stay for the next try", async () => {
    save({ yourLang: "no", langs: LANGS });
    await open();
    pressLang("They speak", "German");
    fireEvent.click(start());
    await waitFor(() => expect(service.started).toHaveLength(1));
    await relay("disconnected");
    expect(langs().used).toHaveLength(6);
    fireEvent.click(line());
    expect([pressed("You speak"), pressed("They speak"), start().disabled]).toEqual([["Norwegian"], ["German"], false]);
  });

  it("never takes the language that is pressed in the other row, however little it is used", async () => {
    save({ yourLang: "de", langs: LANGS });
    await open();
    findLang("They speak", NEW.name);
    expect(langButtons("You speak")).toEqual(["Norwegian", NEW.name, "German"]);
    findLang("You speak", "Swedish");
    expect(langButtons("You speak"), "German, pressed in the same row, is the least used that is free").toEqual(["Norwegian", NEW.name, "Swedish"]);
    expect([pressed("You speak"), pressed("They speak"), saved("yourLang")]).toEqual([["Swedish"], [NEW.name], "sv"]);
  });

  it("the whole line stands in the tooltip, also what it is translated into", async () => {
    service.answer = own("no", "da", "en");
    save({ yourLang: "no", translate: "da" });
    await open();
    pressLang("They speak", "English");
    expect(line().textContent).toBe("Online call · Norwegian and English · translated to Danish");
    expect(line().title).toBe("Online call · Norwegian and English · translated to Danish");
    expect(line().innerHTML).not.toContain("uppercase");
  });

  it("“Translate to” is left alone: the very old “into what I speak” is off for a language it doesn't have", async () => {
    service.answer = own("en", NEW.code);
    save({ yourLang: NEW.code, translate: "1" });
    const known = (await import("@arvid/core/lib/languages")).LANGUAGES.some((l) => l.code === NEW.code);
    await open();
    expect((screen.getByRole("combobox", { name: "Translate to" }) as HTMLSelectElement).value).toBe(known ? NEW.code : "");
  });
});

describe("the Enter that picks a language never starts the meeting", () => {
  beforeEach(() => save({ yourLang: "no", langs: JSON.stringify({ buttons: ["no", "en", "de"], used: [] }) }));

  it("the cursor goes to Start and the next Enter starts; the one that picked doesn't, and neither does holding it down", async () => {
    await open();
    typeLang("They speak", NEW.name);
    pressKey("Enter", { held: 20 });
    await settle();
    expect([pressed("They speak"), service.started.length, box() !== null]).toEqual([[NEW.name], 0, true]);
    expect(document.activeElement).toBe(start());
    pressKey("Enter");
    await waitFor(() => expect(service.started).toHaveLength(1));
    expect(service.started[0]).toMatchObject({ sourceLanguages: { you: "no", them: NEW.code } });
  });

  it("nor does an Enter held down on a button that makes the last choice", async () => {
    await open();
    within(screen.getByRole("group", { name: "They speak" })).getByRole("button", { name: "German" }).focus();
    pressKey("Enter", { held: 20 });
    await settle();
    expect([pressed("They speak"), service.started.length, document.activeElement === start()]).toEqual([["German"], 0, true]);
  });

  it("nor one that belongs to an input method, or comes with Cmd or Ctrl", async () => {
    await open();
    pressLang("They speak", "German");
    typeLang("They speak", NEW.name);
    for (const how of [{ isComposing: true }, { keyCode: 229 }, { metaKey: true }, { ctrlKey: true }]) pressKey("Enter", { ...how, held: 3 });
    await settle();
    expect([pressed("They speak"), langField()!.value, service.started.length]).toEqual([["German"], NEW.name, 0]);
  });

  it("with everything picked from before, a change leaves the cursor on the new button", async () => {
    await open();
    pressLang("They speak", "German");
    typeLang("You speak", "Danish");
    pressKey("Enter", { held: 5 });
    await settle();
    expect([pressed("You speak"), document.activeElement?.textContent, service.started.length]).toEqual([["Danish"], "Danish", 0]);
  });

  it("a service that gets ready while somebody types leaves the cursor in the field", async () => {
    service.answer = { ready: false, reason: null, account: false, languages: null };
    await open();
    pressLang("They speak", "German");
    expect(start().disabled).toBe(true);
    typeLang("They speak", NEW.name);
    await answers(ACCOUNT);
    expect([start().disabled, document.activeElement === langField()]).toEqual([false, true]);
    pressKey("Enter", { held: 5 });
    await settle();
    expect([pressed("They speak"), service.started.length]).toEqual([[NEW.name], 0]);
  });

  it("Escape closes the field and not the box; a second one closes the box", async () => {
    await open();
    typeLang("They speak", "dan");
    pressKey("Escape");
    expect([langField(), box() !== null, document.activeElement === other("They speak")]).toEqual([null, true, true]);
    pressKey("Escape");
    expect(box()).toBeNull();
  });
});

describe("what the service takes", () => {
  const withNew = { yourLang: NEW.code, langs: JSON.stringify({ buttons: ["no", NEW.code, "en"], used: ["no"] }) };

  it("until it has answered, the person's buttons from the whole list, and Start waits", async () => {
    service.answer = new Promise(() => {});
    save(withNew);
    await open("In the room");
    expect([langButtons("Language"), pressed("Language"), start().disabled]).toEqual([["Norwegian", NEW.name, "English"], [NEW.name], true]);
  });

  it("a language it can't take is hidden, not pressed and not found; it is not forgotten, and comes back", async () => {
    save(withNew);
    await open("In the room");
    expect([pressed("Language"), start().disabled]).toEqual([[NEW.name], false]);
    await answers(own("no", "da", "en"));
    expect([langButtons("Language"), pressed("Language"), start().disabled, hint(), line().textContent]).toEqual([["Norwegian", "English"], [], true, "Pick what you speak", "Choose where and who speaks what"]);
    typeLang("Language", NEW.name);
    expect(hits()).toEqual([]);
    typeLang("Language", "Danish");
    expect(hits()).toEqual(["Danish"]);
    expect([saved("yourLang"), langs()]).toEqual([NEW.code, JSON.parse(withNew.langs)]);
    await answers(ACCOUNT);
    expect([langButtons("Language"), pressed("Language"), start().disabled]).toEqual([["Norwegian", NEW.name, "English"], [NEW.name], false]);
  });

  it("every language it takes can be found, whatever the six of old were", async () => {
    service.answer = own("en", NEW.code);
    await open("In the room");
    for (const l of APP_LANGUAGES) {
      typeLang("Language", l.name);
      expect(hits(), l.name).toEqual(["en", NEW.code].includes(l.code) ? [l.name] : []);
    }
  });

  it("an answer that changes while a meeting runs changes nothing in that meeting", async () => {
    save({ ...withNew, theirLang: "en" });
    await open();
    pressLang("They speak", "English");
    fireEvent.click(start());
    await waitFor(() => expect(service.started).toHaveLength(1));
    await relay("live");
    await answers(own("no"));
    await relay("disconnected");
    const file = () => [...tauri.docs.files.entries()].find(([p]) => p.endsWith("/meeting.json"))?.[1];
    await waitFor(() => expect(file()).toBeDefined());
    await waitFor(() => expect(JSON.parse(new TextDecoder().decode(file()))).toMatchObject({ yourLang: NEW.code, theirLang: "en", endedAt: expect.any(String) }));
  });
});

describe("the cursor", () => {
  it("a language that is pressed already and pressed again never takes the cursor later, nor hands it to Start while somebody types", async () => {
    service.answer = { ready: false, reason: null, account: false, languages: null };
    save({ yourLang: "no", langs: JSON.stringify({ buttons: ["no", "en", "de"], used: [] }) });
    await open();
    pressLang("They speak", "German");
    pressLang("They speak", "German");
    typeLang("You speak", "Dan");
    await answers(ACCOUNT);
    expect([langField()?.value, document.activeElement === langField()]).toEqual(["Dan", true]);
    pressKey("Enter");
    await settle();
    expect([pressed("You speak"), service.started.length]).toEqual([["Danish"], 0]);
  });
});

describe("a call, and a service that takes fewer", () => {
  it("what they speak is cut too: Start waits, the line says ?, and a press meanwhile forgets no hidden button", async () => {
    save({ yourLang: "no", langs: JSON.stringify({ buttons: ["no", NEW.code, "en"], used: [] }) });
    await open();
    pressLang("They speak", NEW.name);
    expect(start().disabled).toBe(false);
    await answers(own("no", "da", "en"));
    expect([pressed("They speak"), start().disabled, hint(), line().textContent]).toEqual([[], true, "Pick what they speak", "Choose where and who speaks what"]);
    pressLang("They speak", "English");
    expect([start().disabled, langs().buttons]).toEqual([false, ["no", NEW.code, "en"]]);
  });

  it("a room counts its one language, whatever the other side spoke last", async () => {
    save({ yourLang: "no", theirLang: "de" });
    await open("In the room");
    fireEvent.click(start());
    await waitFor(() => expect(service.started).toHaveLength(1));
    await relay("live");
    expect(langs().used).toEqual(["no"]);
  });
});
