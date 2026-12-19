// @vitest-environment jsdom
// The Settings row "Meetings are saved in: <path>" with "Open folder", and how Shell feeds it: from
// the module that names its meetings folder (Capture's `storage.meetings`). The Tauri modules are
// mocked as arvid-connect.test.tsx does.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { makeT } from "@/shell/i18n";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import { SettingsModal } from "@/shell/settings/SettingsModal";
import { PathText } from "@/components/blocks/path-text";

afterEach(() => { cleanup(); });

const t = makeT("en");
const modalProps = () => ({
  serverUrl: "", token: "", gatewayLocked: false, t, onServerUrl: vi.fn(), onToken: vi.fn(), onClose: vi.fn(),
  detect: null, onDetect: vi.fn(), onUnmute: vi.fn(),
  calendar: null, onCalendarConnect: vi.fn(), onCalendarCancel: vi.fn(), onCalendarDisconnect: vi.fn(), onCalendar: vi.fn(),
  login: null, onLoginSignIn: vi.fn(), onLoginCancel: vi.fn(), onLoginSignOut: vi.fn(),
});

describe("Settings: where the meetings are", () => {
  it("shows 'Meetings are saved in: <path>' and Open folder, which opens once", () => {
    const open = vi.fn();
    render(<SettingsModal {...modalProps()} section="meetings" meetingsFolder={{ text: "~/Documents/Arvid", open }} />);
    expect(screen.getByText("Meetings are saved in: ~/Documents/Arvid")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("no row while the path is unknown, and none without the prop (guard: green on origin/dev)", () => {
    for (const extra of [{ meetingsFolder: { text: null, open: vi.fn() } }, {}]) {
      const { unmount } = render(<SettingsModal {...modalProps()} {...extra} />);
      expect(screen.queryByText(/Meetings are saved in/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Open folder" })).toBeNull();
      unmount();
    }
  });

  it("Shell feeds it from the module that names its meetings folder and hands it to Settings", () => {
    const shell = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/shell/Shell.tsx"), "utf8");
    expect(shell).toContain("useMeetingsFolder({ storage: modules.find((m) => m.storage?.meetings)?.storage ?? null })");
    expect(shell).toContain("meetingsFolder={meetingsFolder}");
  });

  it("the two new texts have their Norwegian words", () => {
    for (const key of ["shell.settings.meetingsFolder", "shell.settings.openFolder"] as const) {
      expect(nb[key], key).toBeTruthy();
      expect(nb[key], key).not.toBe(en[key]);
    }
    expect(nb["shell.settings.meetingsFolder"]).toContain("{path}");
  });
});

describe("PathText", () => {
  const breaks = (text: string) => {
    const { container } = render(<p><PathText text={text} /></p>);
    const p = container.querySelector("p") as HTMLElement;
    const wbrs = Array.from(p.querySelectorAll("wbr"));
    return { p, wbrs, after: wbrs.map((w) => (w.previousSibling?.textContent ?? "").slice(-1)) };
  };

  it("a Mac path gets a break place after every slash and nothing else; the text is the same", () => {
    const text = "Meetings are saved in: /Users/kari/My Meetings/Arvid";
    const { p, wbrs, after } = breaks(text);
    expect(wbrs).toHaveLength(4);
    expect(after).toEqual(["/", "/", "/", "/"]);
    expect(p.textContent).toBe(text);
  });

  it("a Windows path gets one after every backslash", () => {
    const text = String.raw`C:\Users\Kari Nordmann\Arvid`;
    const { p, wbrs, after } = breaks(text);
    expect(wbrs).toHaveLength(3);
    expect(after).toEqual(["\\", "\\", "\\"]);
    expect(p.textContent).toBe(text);
  });

  it("a text without a separator has none, and the folder line uses it with the words in the row", () => {
    expect(breaks("plain").wbrs).toHaveLength(0);
    render(<SettingsModal {...modalProps()} meetingsFolder={{ text: "/Users/kari/Arvid", open: vi.fn() }} />);
    const line = screen.getByText("Meetings are saved in: /Users/kari/Arvid");
    expect(line.querySelectorAll("wbr")).toHaveLength(3);
    expect(line.className).toContain("[overflow-wrap:anywhere]");
    expect(line.className).not.toContain("break-all");
  });
});
