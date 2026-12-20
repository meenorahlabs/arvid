// @vitest-environment jsdom
// The menu bar icon's menu (Mac) and the tray icon's menu (Windows), the shell's side. The shell owns the menu's
// state: a pure function turns the modules' statuses, the one primary action and the words into what Rust draws, and
// the shell sends it with `tray_set` at mount and whenever it changes, and again after a failed send. The menu's Stop
// comes back as `shell:stop-meeting`, which runs the stop the session strip's button runs. Rust's side (the rows per
// state, the icon, the dot) is src-tauri/src/tray_tests.rs.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, cleanup } from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { MicIcon } from "lucide-react";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));
const menu = vi.hoisted(() => {
  const handlers = new Map<string, (e: { payload: unknown }) => void>();
  return {
    handlers,
    fire: (name: string) => handlers.get(name)?.({ payload: null }),
  };
});
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    menu.handlers.set(name, cb);
    return () => menu.handlers.delete(name);
  }),
}));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Shell } from "@/shell/Shell";
import { useShell, type ShellDiagnostic } from "@/shell/services";
import type { ModuleDefinition, ModuleId, ModuleStatus } from "@/shell/contract";
import { makeT, type Locale } from "@/shell/i18n";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { trayMenu, type TrayMenu } from "@/shell/tray";

/** Local wall-clock time, as the shell reads `startedAt`. */
const at = (h: number, m: number) => new Date(2026, 11, 20, h, m).getTime();
const one = (status: ModuleStatus) => new Map<ModuleId, ModuleStatus>([["meeting", status]]);
const meeting: ModuleDefinition = {
  id: "meeting", title: "capture.title", icon: MicIcon, View: () => null,
  home: { primaryAction: { label: "capture.home.startMeeting", onInvoke: () => {} } },
};
const WORDS = {
  en: { start: "Start meeting", stop: "Stop meeting", open: "Open {app}", settings: "Settings…", quit: "Quit {app}" },
  nb: { start: "Start møte", stop: "Stopp møte", open: "Åpne {app}", settings: "Innstillinger…", quit: "Avslutt {app}" },
} as const;

describe("trayMenu: the menu's state and words, from the modules' statuses", () => {
  it("nothing busy is idle: Start, and Open and Quit with {app} kept for Rust to fill, in both languages", () => {
    for (const locale of ["en", "nb"] as const) {
      const t = makeT(locale);
      expect(trayMenu({ modules: [meeting], statuses: new Map(), t }), locale).toEqual({ state: "idle", ...WORDS[locale], line: "" });
      expect(
        trayMenu({ modules: [meeting], statuses: one({ busy: false, startedAt: at(14, 5), stopLabel: "Stop" }), t }),
        `${locale}: a module that is not busy counts for nothing`,
      ).toEqual({ state: "idle", ...WORDS[locale], line: "" });
    }
  });

  it("Start's word is the primary action's own label, whatever it is; with none there is no Start", () => {
    const other: ModuleDefinition = { ...meeting, home: { primaryAction: { label: "capture.title", onInvoke: () => {} } } };
    expect(trayMenu({ modules: [other], statuses: new Map(), t: makeT("en") }).start).toBe("Meeting");
    expect(trayMenu({ modules: [other], statuses: new Map(), t: makeT("nb") }).start).toBe("Møte");
    const none: ModuleDefinition = { id: "plain", title: "capture.title", icon: MicIcon, View: () => null };
    expect(trayMenu({ modules: [none], statuses: new Map(), t: makeT("en") }).start).toBeNull();
  });

  it("starting: a busy module that is pending, even if it already reports a start time", () => {
    for (const [locale, line] of [["en", "Starting the meeting…"], ["nb", "Starter møtet…"]] as const) {
      for (const status of [{ busy: true, pending: true, stopLabel: "Cancel" }, { busy: true, pending: true, startedAt: at(14, 5), stopLabel: "Cancel" }]) {
        const got = trayMenu({ modules: [meeting], statuses: one(status), t: makeT(locale) });
        expect([got.state, got.line], `${locale} ${JSON.stringify(status)}`).toEqual(["starting", line]);
      }
    }
  });

  it("recording: a busy module with a start time, not pending; the line says when it began, as 24-hour HH:MM", () => {
    const cases: Array<[number, string, string]> = [
      [at(14, 5), "Recording since 14:05", "Tar opp siden 14:05"],
      [at(9, 5), "Recording since 09:05", "Tar opp siden 09:05"],
      [at(0, 0), "Recording since 00:00", "Tar opp siden 00:00"],
      [at(12, 0), "Recording since 12:00", "Tar opp siden 12:00"],
      [at(13, 30), "Recording since 13:30", "Tar opp siden 13:30"],
      [at(23, 59), "Recording since 23:59", "Tar opp siden 23:59"],
    ];
    for (const [startedAt, english, norsk] of cases) {
      const status: ModuleStatus = { busy: true, startedAt, stopLabel: "Stop" };
      expect(trayMenu({ modules: [meeting], statuses: one(status), t: makeT("en") })).toMatchObject({ state: "recording", line: english });
      expect(trayMenu({ modules: [meeting], statuses: one(status), t: makeT("nb") })).toMatchObject({ state: "recording", line: norsk });
    }
  });

  it("finishing: busy, not pending and no start time, whether or not a Stop is still offered", () => {
    for (const status of [{ busy: true }, { busy: true, stopLabel: "Stop" }, { busy: true, label: "finalizing" }] as ModuleStatus[]) {
      expect(trayMenu({ modules: [meeting], statuses: one(status), t: makeT("en") })).toMatchObject({ state: "finishing", line: "Finishing the meeting…" });
      expect(trayMenu({ modules: [meeting], statuses: one(status), t: makeT("nb") })).toMatchObject({ state: "finishing", line: "Avslutter møtet…" });
    }
  });

  it("the module's own words never reach the menu: not its label, the meeting's name, the notice, the warning or its Stop word", () => {
    const status: ModuleStatus = {
      busy: true, startedAt: at(14, 5), stopLabel: "End now", label: "reconnecting", name: "Board meeting with Kari Nordmann",
      notice: "Kari Nordmann is speaking", warning: "Call audio dropped out",
    };
    const sent = JSON.stringify(trayMenu({ modules: [meeting], statuses: one(status), t: makeT("en") }));
    expect(sent).toContain("Recording since 14:05");
    for (const never of ["reconnecting", "Board meeting", "Kari", "Call audio", "End now"]) expect(sent, never).not.toContain(never);
  });

  it("every word is in English and Norwegian, with {app} and {time} kept in both, and none is half-technical", () => {
    const words: Record<string, [string, string]> = {
      "shell.tray.stop": ["Stop meeting", "Stopp møte"],
      "shell.tray.open": ["Open {app}", "Åpne {app}"],
      "shell.tray.settings": ["Settings…", "Innstillinger…"],
      "shell.tray.quit": ["Quit {app}", "Avslutt {app}"],
      "shell.tray.recordingSince": ["Recording since {time}", "Tar opp siden {time}"],
      "shell.tray.starting": ["Starting the meeting…", "Starter møtet…"],
      "shell.tray.finishing": ["Finishing the meeting…", "Avslutter møtet…"],
    };
    for (const [key, [english, norsk]] of Object.entries(words)) {
      expect((en as Record<string, string>)[key], key).toBe(english);
      expect((nb as Record<string, string>)[key], key).toBe(norsk);
      for (const word of [english, norsk]) expect(word, word).not.toMatch(/tray|session|menu bar|menylinje|systemstatus/i);
    }
  });
});

/** A module whose Activity reports what the test sets, with a `stop` spy, and gives the test the shell's setLocale. */
function makeModule() {
  const ctl = {
    report: (_status: ModuleStatus) => {},
    setLocale: (_locale: Locale) => {},
    stop: vi.fn(),
    diagnostics: [] as ShellDiagnostic[],
  };
  function Activity({ children }: { children: ReactNode }) {
    const { reportStatus, onDiagnostic, setLocale } = useShell();
    const [status, setStatus] = useState<ModuleStatus>({ busy: false });
    ctl.report = setStatus;
    ctl.setLocale = setLocale;
    useEffect(() => {
      reportStatus({ ...status, stop: ctl.stop });
    }, [reportStatus, status]);
    useEffect(() => onDiagnostic((d) => { ctl.diagnostics.push(d); }), [onDiagnostic]);
    return <>{children}</>;
  }
  const def: ModuleDefinition = { ...meeting, Activity, View: () => <p>view</p> };
  return { def, ctl };
}

const settle = () => act(async () => {});
const fire = async (event: string) => { await act(async () => { menu.fire(event); }); };
const sends = () => vi.mocked(invoke).mock.calls.filter((c) => c[0] === "tray_set").map((c) => (c[1] as { menu: TrayMenu }).menu);
let m: ReturnType<typeof makeModule>;
const mount = async () => {
  render(<Shell modules={[m.def]} initialRoute={{ module: m.def.id }} />);
  await settle();
};
const report = async (status: ModuleStatus) => { await act(async () => { m.ctl.report(status); }); };

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async () => undefined);
  vi.mocked(listen).mockClear();
  m = makeModule();
});
afterEach(() => {
  cleanup();
  menu.handlers.clear();
  localStorage.clear();
});

describe("the shell sends the menu to Rust with tray_set", () => {
  it("once at mount: the idle menu in the window's language", async () => {
    await mount();
    expect(sends()).toEqual([{ state: "idle", ...WORDS.en, line: "" }]);
  });

  it("again on each change of state, and never for a report that changes nothing in the menu", async () => {
    await mount();
    await report({ busy: true, pending: true, label: "starting…", stopLabel: "Cancel" });
    await report({ busy: true, pending: true, label: "connecting", stopLabel: "Cancel" });
    await report({ busy: true, startedAt: at(14, 5), label: "live", stopLabel: "Stop" });
    await report({ busy: true, startedAt: at(14, 5), label: "reconnecting", stopLabel: "Stop", name: "Kari Nordmann's meeting" });
    await report({ busy: true, label: "finalizing" });
    await report({ busy: false });
    expect(sends().map((s) => [s.state, s.line])).toEqual([
      ["idle", ""],
      ["starting", "Starting the meeting…"],
      ["recording", "Recording since 14:05"],
      ["finishing", "Finishing the meeting…"],
      ["idle", ""],
    ]);
  });

  it("again when the language changes, with the same state", async () => {
    await mount();
    await report({ busy: true, startedAt: at(9, 5), stopLabel: "Stop" });
    await act(async () => { m.ctl.setLocale("nb"); });
    expect(sends()).toHaveLength(3);
    expect(sends()[2]).toEqual({ state: "recording", ...WORDS.nb, line: "Tar opp siden 09:05" });
  });

  it("after a failed send: one diagnostic with the state's word only, and the next report sends the same menu again", async () => {
    let fail = false;
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === "tray_set" && fail) {
        fail = false;
        throw new Error("the icon could not be made");
      }
      return undefined;
    });
    await mount();
    fail = true;
    await report({ busy: true, startedAt: at(14, 5), label: "live", stopLabel: "Stop", name: "Kari Nordmann's meeting" });
    expect(sends()).toHaveLength(2);
    expect(m.ctl.diagnostics.filter((d) => d.type === "tray_set_failed")).toEqual([{ type: "tray_set_failed", data: { state: "recording" } }]);
    await report({ busy: true, startedAt: at(14, 5), label: "reconnecting", stopLabel: "Stop", name: "Kari Nordmann's meeting" });
    expect(sends(), "a report that changes nothing in the menu sends it again after a failure").toHaveLength(3);
    expect(sends()[2]).toEqual(sends()[1]);
    await report({ busy: true, startedAt: at(14, 5), label: "live", stopLabel: "Stop", name: "Kari Nordmann's meeting" });
    expect(sends(), "and then not again for the same menu").toHaveLength(3);
  });
});

describe("shell:stop-meeting, the menu's Stop meeting", () => {
  it("is listened for once, and runs the stop of the busy module that offers a Stop, as the strip's button does", async () => {
    await mount();
    expect(vi.mocked(listen).mock.calls.filter((c) => c[0] === "shell:stop-meeting")).toHaveLength(1);
    await report({ busy: true, startedAt: at(14, 5), stopLabel: "Stop" });
    await fire("shell:stop-meeting");
    expect(m.ctl.stop).toHaveBeenCalledTimes(1);
    await report({ busy: true, pending: true, stopLabel: "Cancel" });
    await fire("shell:stop-meeting");
    expect(m.ctl.stop, "while starting it ends the start, as the strip's Cancel does").toHaveBeenCalledTimes(2);
  });

  it("does nothing while idle, or while the busy module offers no Stop", async () => {
    await mount();
    expect(menu.handlers.has("shell:stop-meeting"), "the listener must exist for 'nothing' to mean anything").toBe(true);
    await fire("shell:stop-meeting");
    await report({ busy: true, label: "finalizing" });
    await fire("shell:stop-meeting");
    expect(m.ctl.stop).not.toHaveBeenCalled();
  });
});

describe("the names Rust and the shell share", () => {
  it("the menu's Stop event and tray_set's one argument are spelled the same on both sides", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const rust = fs.readFileSync(resolve(here, "../../../src-tauri/src/tray.rs"), "utf8");
    const shell = fs.readFileSync(resolve(here, "../../../src/shell/Shell.tsx"), "utf8");
    expect(rust).toContain('pub(crate) const STOP_MEETING_EVENT: &str = "shell:stop-meeting";');
    expect(shell).toContain('const STOP_MEETING_EVENT = "shell:stop-meeting";');
    expect(shell).toContain("listen(STOP_MEETING_EVENT,");
    expect(rust).toMatch(/pub fn tray_set\([^)]*\bmenu: Menu\b/);
  });
});
