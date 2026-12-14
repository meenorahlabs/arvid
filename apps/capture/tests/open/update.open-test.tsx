// @vitest-environment jsdom
// The open build checks its own update feed: the hook asks Rust with an empty
// gateway and no token, so Rust picks the build's static feed (or says there
// is none). Run only by vitest.open.config.ts, which resolves the .open twin.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { useEffect } from "react";
import { MicIcon } from "lucide-react";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.0.0-test") }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { invoke } from "@tauri-apps/api/core";
import { Shell } from "@/shell/Shell";
import { useShell, type ShellDiagnostic } from "@/shell/services";
import type { ModuleDefinition } from "@/shell/contract";
import {
  APPLY_UPDATE_COMMAND,
  CHECK_INTERVAL_MS,
  CHECK_UPDATE_COMMAND,
  FIRST_CHECK_DELAY_MS,
} from "@/shell/update/useUpdate";

const rust = {
  check: vi.fn<() => Promise<unknown>>(async () => null),
  apply: vi.fn<() => Promise<unknown>>(() => new Promise(() => {})),
};

const diagnostics: ShellDiagnostic[] = [];
function Activity({ children }: { children: React.ReactNode }) {
  const { onDiagnostic } = useShell();
  useEffect(() => onDiagnostic((d) => { diagnostics.push(d); }), [onDiagnostic]);
  return <>{children}</>;
}
const def: ModuleDefinition = { id: "a", title: "Alpha", icon: MicIcon, Activity, View: () => <p>view</p> };

const settle = () => act(async () => {});
const tick = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter((c) => c[0] === cmd);
const line = () => document.querySelector('[data-slot="update"]');
const mountAndCheck = async () => {
  render(<Shell modules={[def]} initialRoute={{ module: "a" }} />);
  await settle();
  await tick(FIRST_CHECK_DELAY_MS);
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  diagnostics.length = 0;
  rust.check.mockReset().mockImplementation(async () => null);
  rust.apply.mockReset().mockImplementation(() => new Promise(() => {}));
  vi.mocked(invoke).mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === CHECK_UPDATE_COMMAND) return rust.check();
    if (cmd === APPLY_UPDATE_COMMAND) return rust.apply();
    return undefined;
  });
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe("the open build's update check", () => {
  it("asks with an empty gateway after 5s, with no token", async () => {
    // The Shell reads these; the twin must still pass empty values.
    localStorage.setItem("arvid-capture.serverUrl", "https://gw.example.test");
    localStorage.setItem("arvid-capture.token", "tok_example");
    render(<Shell modules={[def]} initialRoute={{ module: "a" }} />);
    await settle();
    await tick(FIRST_CHECK_DELAY_MS - 1);
    expect(calls(CHECK_UPDATE_COMMAND)).toHaveLength(0);
    await tick(1);
    expect(calls(CHECK_UPDATE_COMMAND)).toEqual([[CHECK_UPDATE_COMMAND, { baseUrl: "", token: "" }]]);
  });

  it("repeats every four hours", async () => {
    await mountAndCheck();
    expect(calls(CHECK_UPDATE_COMMAND)).toHaveLength(1);
    await tick(CHECK_INTERVAL_MS);
    await settle();
    expect(calls(CHECK_UPDATE_COMMAND)).toHaveLength(2);
  });

  it("an update shows the line and Update invokes apply_update with empty values", async () => {
    rust.check.mockImplementation(async () => ({ version: "0.0.99", notes: null }));
    await mountAndCheck();
    expect(screen.getByText("Arvid 0.0.99 is available")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await settle();
    expect(calls(APPLY_UPDATE_COMMAND)).toEqual([[APPLY_UPDATE_COMMAND, { baseUrl: "", token: "" }]]);
  });

  it("a 'no update feed' rejection shows nothing and is a check_update_failed diagnostic only", async () => {
    rust.check.mockImplementation(async () => { throw new Error("no update feed in this build"); });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await mountAndCheck();
      expect(line()).toBeNull();
      expect(diagnostics).toEqual([
        { type: "check_update_failed", data: { error: "Error: no update feed in this build" } },
      ]);
    } finally {
      quiet.mockRestore();
    }
  });
});
