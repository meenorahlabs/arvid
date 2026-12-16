// @vitest-environment jsdom
// The shell's `shell:start-meeting` entrance (MEE-276, MEE-86's menu bar item) with a SYNTHETIC
// registry: the listener is registered once, and it invokes the one declared primary action.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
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
import type { ModuleDefinition, Navigate } from "@/shell/contract";

function makeModule(id: string, title: string) {
  const def: ModuleDefinition = {
    id, title, icon: MicIcon,
    View: ({ params }: { params?: Record<string, string> }) => <div data-testid={`view-${id}`} data-view={params?.view} />,
  };
  return { def };
}

const settle = () => act(async () => {});
const fire = async (event: string) => { await act(async () => { menu.fire(event); }); };

let a: ReturnType<typeof makeModule>;
let b: ReturnType<typeof makeModule>;
const mount = async (...defs: ModuleDefinition[]) => {
  render(<Shell modules={defs} initialRoute={{ module: defs[0].id }} />);
  await settle();
};

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  vi.mocked(listen).mockClear();
  a = makeModule("a", "Alpha");
  b = makeModule("b", "Beta");
});
afterEach(() => {
  menu.handlers.clear();
  localStorage.clear();
});

describe("shell:start-meeting (MEE-276, MEE-86's entrance)", () => {
  it("is listened for once at mount, beside the menu events", async () => {
    await mount(a.def, b.def);
    const names = vi.mocked(listen).mock.calls.map((c) => c[0]);
    expect(names.filter((n) => n === "shell:start-meeting")).toHaveLength(1);
    expect(names).toEqual(expect.arrayContaining(["menu:settings", "menu:quit", "shell:start-meeting"]));
  });

  it("invokes the ONE registered primary action with navigate, and the route follows", async () => {
    const onInvoke = vi.fn((nav: Navigate) => nav({ module: "a", params: { view: "live" } }));
    const withPrimary: ModuleDefinition = { ...a.def, home: { primaryAction: { label: "capture.home.startMeeting", onInvoke } } };
    render(<Shell modules={[withPrimary, b.def]} initialRoute={{ module: "b" }} />);
    await settle();
    await fire("shell:start-meeting");
    expect(onInvoke).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("view-a").getAttribute("data-view")).toBe("live");
  });

  it("shell:record-meeting (the card's Start meeting) invokes the same action, asking it to record", async () => {
    const onInvoke = vi.fn((nav: Navigate, how?: "record") => nav({ module: "a", params: { view: how ?? "none" } }));
    const withPrimary: ModuleDefinition = { ...a.def, home: { primaryAction: { label: "capture.home.startMeeting", onInvoke } } };
    render(<Shell modules={[withPrimary, b.def]} initialRoute={{ module: "b" }} />);
    await settle();
    expect(vi.mocked(listen).mock.calls.filter((c) => c[0] === "shell:record-meeting")).toHaveLength(1);
    await fire("shell:record-meeting");
    expect(onInvoke).toHaveBeenCalledTimes(1);
    expect(onInvoke.mock.calls[0][1]).toBe("record");
    expect(screen.getByTestId("view-a").getAttribute("data-view")).toBe("record");
    await fire("shell:start-meeting");
    expect(onInvoke.mock.calls[1][1], "Change… still opens the box").toBeUndefined();
  });

  it("with no module declaring a primary action it does nothing (and does not throw)", async () => {
    await mount(a.def, b.def);
    // The listener must exist for "does nothing" to mean anything.
    expect(menu.handlers.has("shell:start-meeting")).toBe(true);
    await fire("shell:start-meeting");
    expect(screen.getByTestId("view-a")).toBeTruthy();
  });
});
