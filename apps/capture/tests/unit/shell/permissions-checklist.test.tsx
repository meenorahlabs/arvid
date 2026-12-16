// @vitest-environment jsdom
// Home's checklist before the first meeting (src/shell/permissions/): Rust's `permissions_get` answer decides it. Not
// asked yet shows "Allow microphone", which asks the way a meeting does and reads the state again; blocked or
// restricted shows "Open System Settings" at the microphone's page; allowed, unknown, off macOS, a wrong shape or a
// refused call show nothing. Call audio is a line with its own System Settings page and no state. The state is read
// again each time the window gets the focus, so the checklist comes back if the permission goes. Shell hands it to Home
// in `top`, above the next meeting.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Checklist } from "@/shell/permissions/Checklist";
import {
  CALL_AUDIO_SETTINGS_URL, MIC_SETTINGS_URL, PERMISSIONS_COMMAND, readPermissions, type PermissionsDeps,
} from "@/shell/permissions/usePermissions";
import { makeT } from "@/shell/services";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const src = (rel: string) => fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../..", rel), "utf8");
const flush = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
};

function fake(first: unknown) {
  let answer = first;
  const focus: (() => void)[] = [];
  const stop = vi.fn();
  const deps = {
    invoke: vi.fn(async (_cmd: string) => answer),
    openUrl: vi.fn(async (_url: string) => {}),
    askMicrophone: vi.fn(async () => { answer = { supported: true, microphone: "allowed" }; }),
    onFocus: vi.fn((h: () => void) => { focus.push(h); return stop; }),
  } satisfies PermissionsDeps;
  return { deps, set: (v: unknown) => { answer = v; }, focus: () => focus.forEach((h) => h()), stop };
}
const mic = (microphone: string) => ({ supported: true, microphone });
async function show(deps: PermissionsDeps) {
  const r = render(<Checklist t={makeT("en")} deps={deps} />);
  await flush();
  return r;
}
const list = () => screen.queryByRole("region", { name: "Before your first meeting" });

afterEach(cleanup);

describe("Home's permissions checklist", () => {
  it("not asked yet: Allow asks for the microphone, reads again, and the checklist goes", async () => {
    const f = fake(mic("notAsked"));
    await show(f.deps);
    expect(f.deps.invoke).toHaveBeenCalledWith(PERMISSIONS_COMMAND);
    expect(list()!.textContent).toContain("Arvid needs your microphone to hear you.");
    fireEvent.click(screen.getByRole("button", { name: "Allow microphone" }));
    await flush();
    expect(f.deps.askMicrophone).toHaveBeenCalledTimes(1);
    expect(f.deps.invoke).toHaveBeenCalledTimes(2);
    expect(list()).toBeNull();
  });

  it("a refused prompt reads back as blocked", async () => {
    const f = fake(mic("notAsked"));
    f.deps.askMicrophone.mockImplementation(async () => { f.set(mic("denied")); throw new Error("NotAllowedError"); });
    await show(f.deps);
    fireEvent.click(screen.getByRole("button", { name: "Allow microphone" }));
    await flush();
    expect(list()!.textContent).toContain("The microphone is blocked for Arvid.");
  });

  it("blocked or restricted: Open System Settings opens the microphone's page", async () => {
    for (const state of ["denied", "restricted"]) {
      const f = fake(mic(state));
      await show(f.deps);
      const row = list()!.querySelector('[data-row="microphone"]') as HTMLElement;
      expect(row.textContent).toContain("Allow it in System Settings");
      fireEvent.click(row.querySelector("button")!);
      expect(f.deps.openUrl).toHaveBeenCalledWith(MIC_SETTINGS_URL);
      cleanup();
    }
  });

  it("call audio is a line without a state, with its own settings page", async () => {
    const f = fake(mic("notAsked"));
    await show(f.deps);
    const row = list()!.querySelector('[data-row="call-audio"]') as HTMLElement;
    expect(row.textContent).toBe(`${en["shell.home.permissions.call"]}${en["shell.home.permissions.callText"]}Open System Settings`);
    fireEvent.click(row.querySelector("button")!);
    expect(f.deps.openUrl).toHaveBeenCalledWith(CALL_AUDIO_SETTINGS_URL);
  });

  it("allowed, unknown, off macOS, a wrong shape or a refused call show nothing", async () => {
    for (const answer of [mic("allowed"), mic("unknown"), { supported: false, microphone: null }, mic("maybe"), null, "x"]) {
      await show(fake(answer).deps);
      expect(list(), JSON.stringify(answer)).toBeNull();
      cleanup();
    }
    const f = fake(null);
    f.deps.invoke.mockRejectedValue(new Error("no"));
    await show(f.deps);
    expect(list()).toBeNull();
  });

  it("comes back when the permission goes, read at the next focus; stops listening when Home goes", async () => {
    const f = fake(mic("allowed"));
    const r = await show(f.deps);
    expect(list()).toBeNull();
    f.set(mic("denied"));
    await act(async () => { f.focus(); });
    await flush();
    expect(list()).not.toBeNull();
    r.unmount();
    expect(f.stop).toHaveBeenCalledTimes(1);
  });

  it("reads only what Rust says", () => {
    expect(readPermissions(mic("notAsked"))).toBe("notAsked");
    expect(readPermissions({ supported: false, microphone: "allowed" })).toBeNull();
    expect(readPermissions({ supported: true })).toBeNull();
  });

  it("every word has its Norwegian line, and Shell puts the checklist on Home", () => {
    for (const k of Object.keys(en).filter((k) => k.startsWith("shell.home.permissions."))) {
      expect(nb[k as keyof typeof nb], k).toBeTruthy();
    }
    expect(src("src/shell/Shell.tsx")).toContain("top={<><Checklist t={t} /><NextMeeting t={t} locale={locale} /></>}");
    expect(MIC_SETTINGS_URL).toBe("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
  });
});
