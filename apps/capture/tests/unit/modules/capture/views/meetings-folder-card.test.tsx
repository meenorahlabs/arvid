// @vitest-environment jsdom
// Hjem's Meetings card: always there (it reads no session), one button that makes, then opens, this
// edition's events folder (EVENTS_DIR: "arvid-capture/events" in the team build, "Arvid/events" in
// Arvid Open, through the storage twin), and Capture declares it last on Hjem beside its meetings
// folder. The test is edition-agnostic: the open vitest config runs it against storage.open.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
vi.mock("@tauri-apps/api/path", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/api/path")>()), documentDir: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/plugin-fs")>()), mkdir: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/plugin-opener")>()), openPath: vi.fn() }));
import { documentDir } from "@tauri-apps/api/path";
import { BaseDirectory, mkdir } from "@tauri-apps/plugin-fs";
import { openPath } from "@tauri-apps/plugin-opener";
import { renderInShell } from "../../../../helpers/renderInShell";
import { MeetingsFolderCard } from "@/modules/capture/views/home-cards";
import { capture } from "@/modules/capture";
import { CAPTURE_ROOT, EVENTS_DIR } from "@/modules/capture/storage";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

beforeEach(() => {
  vi.mocked(documentDir).mockReset().mockResolvedValue("/Users/sam/Documents");
  vi.mocked(mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(openPath).mockReset().mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); });

const card = () => screen.getByRole("region", { name: "Meetings" });

describe("Hjem's Meetings card", () => {
  it("is always there: the Meetings card with Open meetings folder, with no meeting and no session", () => {
    renderInShell(<MeetingsFolderCard />);
    expect(within(card()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Open meetings folder"]);
  });

  it("Open meetings folder makes, then opens, this edition's events folder", async () => {
    expect(["arvid-capture/events", "Arvid/events"]).toContain(EVENTS_DIR);
    renderInShell(<MeetingsFolderCard />);
    fireEvent.click(within(card()).getByRole("button", { name: "Open meetings folder" }));
    await vi.waitFor(() => expect(openPath).toHaveBeenCalledTimes(1));
    expect(openPath).toHaveBeenCalledWith(`/Users/sam/Documents/${EVENTS_DIR}`);
    expect(mkdir).toHaveBeenCalledWith(EVENTS_DIR, { baseDir: BaseDirectory.Document, recursive: true });
    expect(vi.mocked(mkdir).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(openPath).mock.invocationCallOrder[0]);
  });

  it("on Windows, Open meetings folder opens the string the Upload view opens: Documents, '/', then the folder", async () => {
    vi.mocked(documentDir).mockResolvedValue("C:\\Users\\sam\\Documents");
    renderInShell(<MeetingsFolderCard />);
    fireEvent.click(within(card()).getByRole("button", { name: "Open meetings folder" }));
    await vi.waitFor(() => expect(openPath).toHaveBeenCalledTimes(1));
    expect(openPath).toHaveBeenCalledWith(`C:\\Users\\sam\\Documents/${EVENTS_DIR}`);
  });

  it("a refused open is caught (no unhandled rejection) and the card stays", async () => {
    vi.mocked(openPath).mockRejectedValueOnce(new Error("Not allowed to open path"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderInShell(<MeetingsFolderCard />);
    fireEvent.click(within(card()).getByRole("button", { name: "Open meetings folder" }));
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(card()).not.toBeNull();
    warn.mockRestore();
  });
});

describe("Capture's manifest", () => {
  it("declares the Meetings card last on Hjem and names its meetings folder", () => {
    expect(capture.home?.cards?.map((c) => c.id).at(-1)).toBe("meetings-folder");
    expect(capture.home?.cards?.at(-1)?.Component).toBe(MeetingsFolderCard);
    expect(capture.storage).toEqual({ root: CAPTURE_ROOT, meetings: EVENTS_DIR });
    expect(EVENTS_DIR).toBe(`${CAPTURE_ROOT}/events`);
  });

  it("the card's two texts have their Norwegian words", () => {
    for (const key of ["capture.home.meetings", "capture.home.openMeetingsFolder"] as const) {
      expect(nb[key], key).toBeTruthy();
      expect(nb[key], key).not.toBe(en[key]);
    }
  });
});
