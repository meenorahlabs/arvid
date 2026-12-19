// @vitest-environment jsdom
// The shell's quit flow and busy registry (spec §4.3, §4.4) with a SYNTHETIC
// registry: two modules whose Activities report busy on command, so the cases
// one Capture cannot produce are pinned here — two busy modules, a stop that
// flips busy synchronously, a module that is idle by the time confirm is
// clicked, a rejected `set_busy`, and the settings lock as an OR. The real
// Capture flow is tests/unit/components/app-quit.test.tsx.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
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
import { Shell } from "@/shell/Shell";
import { useShell, type ShellDiagnostic } from "@/shell/services";
import type { ModuleDefinition } from "@/shell/contract";

/** A module whose Activity reports whatever the test tells it to. `stop` is a
 *  spy; with `syncStop` it also flips busy off synchronously, the way a stop
 *  that needs no rollup would. */
function makeModule(
  id: string,
  title: string,
  opts: { syncStop?: boolean; holdDiagnostics?: boolean; throwOnDiagnostic?: boolean } = {},
) {
  const ctl = {
    setBusy: (_busy: boolean) => {},
    setLocked: (_locked: boolean) => {},
    stop: vi.fn(),
    diagnostics: [] as ShellDiagnostic[],
  };
  ctl.stop = vi.fn(() => { if (opts.syncStop) ctl.setBusy(false); });
  function Activity({ children }: { children: ReactNode }) {
    const { reportStatus, onDiagnostic } = useShell();
    const [busy, setBusy] = useState(false);
    const [locked, setLocked] = useState(false);
    ctl.setBusy = setBusy;
    ctl.setLocked = setLocked;
    useEffect(() => {
      reportStatus({ busy, label: busy ? "live" : undefined, gatewayLocked: locked, stop: ctl.stop });
    }, [reportStatus, busy, locked]);
    useEffect(() => onDiagnostic((d) => {
      if (opts.throwOnDiagnostic) throw new Error("logger broke");
      ctl.diagnostics.push(d);
      // A write that never lands, for the cap test.
      if (opts.holdDiagnostics) return new Promise<void>(() => {});
    }), [onDiagnostic]);
    return <>{children}</>;
  }
  const def: ModuleDefinition = {
    id, title, icon: MicIcon, Activity,
    View: () => <p>{`view ${id}`}</p>,
  };
  return { def, ctl };
}

const settle = () => act(async () => {});
const fire = async (event: string) => { await act(async () => { menu.fire(event); }); };
const quitCalls = () => vi.mocked(invoke).mock.calls.filter((c) => c[0] === "quit_app").length;
const busySends = () =>
  vi.mocked(invoke).mock.calls
    .filter((c) => c[0] === "set_busy")
    .map((c) => (c[1] as { modules: string[] }).modules);
const prompt = () => screen.queryByRole("dialog", { name: /quit/i });
const confirm = async () => {
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /end and quit/i })); });
};

let a: ReturnType<typeof makeModule>;
let b: ReturnType<typeof makeModule>;
const mount = async (...defs: ModuleDefinition[]) => {
  render(<Shell modules={defs} initialRoute={{ module: defs[0].id }} />);
  await settle();
};

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  a = makeModule("a", "Alpha");
  b = makeModule("b", "Beta");
});
afterEach(() => {
  menu.handlers.clear();
  localStorage.clear();
});

describe("menu:quit", () => {
  it("with nothing busy: quits at once and shows no prompt (Rust's registry was stale)", async () => {
    await mount(a.def);
    await fire("menu:quit");
    expect(prompt()).toBeNull();
    expect(quitCalls()).toBe(1);
  });

  it("with a busy module: prompts, naming it; cancel does nothing", async () => {
    await mount(a.def, b.def);
    await act(async () => { a.ctl.setBusy(true); });
    await fire("menu:quit");
    expect(prompt()).not.toBeNull();
    expect(screen.getByText("Alpha is still running. End it and quit?")).toBeTruthy();

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /cancel/i })); });
    expect(prompt()).toBeNull();
    expect(a.ctl.stop).not.toHaveBeenCalled();
    expect(quitCalls()).toBe(0);
  });

  // (a) Idle by the time confirm is clicked: no stop runs, no status will
  // change, so the exit is decided right after the stops or never. Deleting
  // the immediate evaluation in Shell.tsx `onQuitConfirm` turns this red.
  it("(a) already idle at confirm: quit_app exactly once, with no later status change", async () => {
    await mount(a.def);
    await act(async () => { a.ctl.setBusy(true); });
    await fire("menu:quit");
    await act(async () => { a.ctl.setBusy(false); });   // ended while the prompt was up
    expect(prompt()).not.toBeNull();
    expect(screen.getByText("Nothing is running any more. Quit?")).toBeTruthy();

    await confirm();
    expect(a.ctl.stop).not.toHaveBeenCalled();
    expect(quitCalls()).toBe(1);
  });

  // (a′) The other synchronous shape: a stop that flips busy off at once. The
  // re-render it causes carries the exit; still exactly one quit_app.
  it("(a′) a stop that leaves busy false synchronously: quit_app exactly once", async () => {
    a = makeModule("a", "Alpha", { syncStop: true });
    await mount(a.def);
    await act(async () => { a.ctl.setBusy(true); });
    await fire("menu:quit");

    await confirm();
    expect(a.ctl.stop).toHaveBeenCalledTimes(1);
    expect(quitCalls()).toBe(1);
  });

  // (b) Two busy modules: both are stopped on confirm; the exit waits for BOTH.
  it("(b) two busy modules: both stopped, quit_app only after both report idle", async () => {
    await mount(a.def, b.def);
    await act(async () => { a.ctl.setBusy(true); b.ctl.setBusy(true); });
    await fire("menu:quit");
    expect(screen.getByText("Alpha and Beta are still running. End them and quit?")).toBeTruthy();

    await confirm();
    expect(a.ctl.stop).toHaveBeenCalledTimes(1);
    expect(b.ctl.stop).toHaveBeenCalledTimes(1);
    expect(quitCalls()).toBe(0);

    await act(async () => { a.ctl.setBusy(false); });
    expect(quitCalls()).toBe(0);           // Beta is still busy

    await act(async () => { b.ctl.setBusy(false); });
    expect(quitCalls()).toBe(1);
  });

  // Confirm arms the quit; a later Cancel must disarm it. Sequence: confirm
  // (stop in flight, module still busy) → ⌘Q again → Cancel → the module ends.
  // Without the disarm the app exits on the earlier confirm.
  it("cancel after an earlier confirm disarms the pending quit", async () => {
    await mount(a.def);
    await act(async () => { a.ctl.setBusy(true); });
    await fire("menu:quit");
    await confirm();
    expect(a.ctl.stop).toHaveBeenCalledTimes(1);
    expect(quitCalls()).toBe(0);           // still busy: the stop is in flight

    await fire("menu:quit");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /keep arvid open/i })); });
    expect(prompt()).toBeNull();

    await act(async () => { a.ctl.setBusy(false); });
    expect(quitCalls()).toBe(0);
  });

  // While the stops run the prompt becomes the "ending" state: it names what is
  // still finishing, with each module's own label, and closes with the quit.
  it("after confirm the prompt shows Ending… with each busy module's label until the quit", async () => {
    await mount(a.def, b.def);
    await act(async () => { a.ctl.setBusy(true); b.ctl.setBusy(true); });
    await fire("menu:quit");
    await confirm();

    expect(prompt()).not.toBeNull();
    expect(screen.getByText(/^Ending Alpha and Beta/)).toBeTruthy();
    expect(screen.getByText("Alpha · live")).toBeTruthy();
    expect(screen.getByText("Beta · live")).toBeTruthy();

    await act(async () => { a.ctl.setBusy(false); });
    expect(screen.queryByText("Alpha · live")).toBeNull();
    expect(screen.getByText(/^Ending Beta/)).toBeTruthy();
    expect(quitCalls()).toBe(0);

    await act(async () => { b.ctl.setBusy(false); });
    expect(quitCalls()).toBe(1);
    expect(prompt()).toBeNull();
  });

  // The awaited trace write must never hold the exit for long: a handler whose
  // write never settles is overtaken by the 500 ms cap.
  it("a diagnostic write that never settles releases quit_app at the 500 ms cap", async () => {
    vi.useFakeTimers();
    try {
      a = makeModule("a", "Alpha", { holdDiagnostics: true });
      await mount(a.def);
      await fire("menu:quit");                   // idle: quits at once — but the line is awaited
      expect(quitCalls()).toBe(0);
      await act(async () => { vi.advanceTimersByTime(499); });
      expect(quitCalls()).toBe(0);
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(quitCalls()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // A module's logger must not be able to stop the quit: a handler that throws
  // is reported and the flow continues. Deleting the try/catch around the
  // handler call in Shell.tsx reportDiagnostic turns this red.
  it("a diagnostic handler that throws does not stop the quit", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      a = makeModule("a", "Alpha", { throwOnDiagnostic: true });
      await mount(a.def);
      await fire("menu:quit");
      expect(quitCalls()).toBe(1);
      expect(quiet).toHaveBeenCalledWith("[shell] diagnostic handler threw", expect.any(Error));
    } finally {
      quiet.mockRestore();
    }
  });

  // A quit_app that rejects must not end in a closed dialog and a running app
  // — that is the silence again. The dialog comes back and says what happened.
  it("a rejected quit_app reopens the dialog with the failure, and Keep Arvid open dismisses it", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "quit_app") throw new Error("ipc down");
    });
    try {
      await mount(a.def);
      await fire("menu:quit");
      expect(quitCalls()).toBe(1);
      expect(prompt()).not.toBeNull();
      expect(screen.getByText("Arvid could not quit. Try ⌘Q again, or Quit from the Dock.")).toBeTruthy();
      expect(document.body.textContent).not.toContain("ipc down");
      expect(quiet).toHaveBeenCalledWith("[shell] quit_app_failed", { error: "Error: ipc down" });
      expect(a.ctl.diagnostics).toContainEqual({ type: "quit_app_failed", data: { error: "Error: ipc down" } });

      await act(async () => { fireEvent.click(screen.getByRole("button", { name: /keep arvid open/i })); });
      expect(prompt()).toBeNull();
    } finally {
      vi.mocked(invoke).mockImplementation(async () => {});
      quiet.mockRestore();
    }
  });

  it("a module going idle on its own never quits the app", async () => {
    await mount(a.def);
    await act(async () => { a.ctl.setBusy(true); });
    await act(async () => { a.ctl.setBusy(false); });
    expect(quitCalls()).toBe(0);
  });
});

describe("set_busy (spec §4.4)", () => {
  // (c) The registry is REPLACED: `[]` on mount even though nothing changed —
  // that is what clears a registry gone stale across a webview reload — then
  // the exact set on each change, and nothing when a re-report leaves the set
  // as it was. Initialising Shell.tsx's `sentBusyKey` to the current key
  // (transition-only, usePanelBridge's pattern) drops the first `[]` → red.
  it("(c) [] on mount, then the exact set on every change, nothing on a same-set re-report", async () => {
    await mount(a.def, b.def);
    expect(busySends()).toEqual([[]]);

    await act(async () => { a.ctl.setBusy(true); });
    expect(busySends()).toEqual([[], ["a"]]);

    await act(async () => { a.ctl.setLocked(true); });   // status changed, set did not
    expect(busySends()).toEqual([[], ["a"]]);

    await act(async () => { b.ctl.setBusy(true); });
    expect(busySends()).toEqual([[], ["a"], ["a", "b"]]);

    await act(async () => { a.ctl.setBusy(false); });
    expect(busySends()).toEqual([[], ["a"], ["a", "b"], ["b"]]);

    await act(async () => { b.ctl.setBusy(false); });
    expect(busySends()).toEqual([[], ["a"], ["a", "b"], ["b"], []]);
  });

  // A rejected send leaves Rust with the wrong answer until the next send. The
  // failed key is forgotten, so the next status REPORT — a same-set re-report
  // is enough — re-sends. Deleting `sentBusyKey.current = null` in the catch
  // turns this red.
  it("a rejected set_busy is re-sent on the next status report, even with the set unchanged", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    let failing = false;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "set_busy" && failing) throw new Error("ipc down");
    });
    try {
      await mount(a.def);
      failing = true;
      await act(async () => { a.ctl.setBusy(true); });   // ["a"] — rejected
      expect(busySends()).toEqual([[], ["a"]]);
      expect(a.ctl.diagnostics).toHaveLength(1);

      failing = false;
      await act(async () => { a.ctl.setLocked(true); });  // same set, new report
      expect(busySends()).toEqual([[], ["a"], ["a"]]);   // re-sent
      expect(a.ctl.diagnostics).toHaveLength(1);         // and it succeeded

      await act(async () => { a.ctl.setLocked(false); }); // succeeded: no re-send now
      expect(busySends()).toEqual([[], ["a"], ["a"]]);
    } finally {
      vi.mocked(invoke).mockImplementation(async () => {});
      quiet.mockRestore();
    }
  });

  it("a rejected set_busy is not swallowed: console.error, and every module's onDiagnostic hears it", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "set_busy") throw new Error("ipc down");
    });
    try {
      await mount(a.def, b.def);
      await act(async () => { a.ctl.setBusy(true); });

      const failure = { type: "set_busy_failed", data: { modules: ["a"], error: "Error: ipc down" } };
      expect(quiet).toHaveBeenCalledWith("[shell] set_busy_failed", failure.data);
      expect(a.ctl.diagnostics).toContainEqual(failure);
      expect(b.ctl.diagnostics).toContainEqual(failure);
      // The mount-time send failed too, and was reported as such.
      expect(a.ctl.diagnostics[0]).toEqual({ type: "set_busy_failed", data: { modules: [], error: "Error: ipc down" } });
    } finally {
      vi.mocked(invoke).mockImplementation(async () => {});
      quiet.mockRestore();
    }
  });
});

describe("menu:settings", () => {
  const gateway = () => screen.getByLabelText(/gateway/i) as HTMLInputElement;

  it("opens the shell's Settings; the gateway lock under Advanced is an OR over the modules; Escape closes", async () => {
    localStorage.setItem("arvid-capture.serverUrl", "https://gw.example");
    // Advanced is listed once the sign-in is read: the team build's answer.
    const signedOut = { supported: true, configured: true, status: "signedOut", name: null, email: null, reason: null, lastError: null };
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === "login_status_get" ? signedOut : undefined));
    try {
      await mount(a.def, b.def);
      expect(screen.queryByRole("dialog", { name: /settings/i })).toBeNull();

      await fire("menu:settings");
      expect(screen.getByRole("dialog", { name: /settings/i })).toBeTruthy();
      await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Advanced" })); });
      expect(screen.getByRole("tabpanel", { name: "Advanced" }).contains(gateway())).toBe(true);
      expect(gateway().value).toBe("https://gw.example");
      expect(gateway().disabled).toBe(false);

      await act(async () => { b.ctl.setLocked(true); });     // only Beta locks it
      expect(gateway().disabled).toBe(true);

      await act(async () => { b.ctl.setLocked(false); });
      expect(gateway().disabled).toBe(false);

      await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
      expect(screen.queryByRole("dialog", { name: /settings/i })).toBeNull();
    } finally {
      vi.mocked(invoke).mockImplementation(async () => {});
    }
  });
});
