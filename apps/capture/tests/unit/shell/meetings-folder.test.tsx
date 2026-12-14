// @vitest-environment jsdom
// Settings' "Meetings are saved in" line: the path each edition shows (its own folder under Documents,
// `~` for the home folder on a Mac, the whole path on Windows) and what "Open folder" opens: the
// edition's events folder, made first if it is missing (UploadView's open-folder steps). Tauri's path,
// fs and opener calls are fakes; nothing touches the disk.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
vi.mock("@tauri-apps/api/path", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/api/path")>()), documentDir: vi.fn(), homeDir: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/plugin-fs")>()), mkdir: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", async (orig) => ({ ...(await orig<typeof import("@tauri-apps/plugin-opener")>()), openPath: vi.fn() }));
import { documentDir, homeDir } from "@tauri-apps/api/path";
import { BaseDirectory, mkdir } from "@tauri-apps/plugin-fs";
import { openPath } from "@tauri-apps/plugin-opener";
import { meetingsFolderText, useMeetingsFolder } from "@/shell/settings/meetingsFolder";

beforeEach(() => {
  vi.mocked(documentDir).mockReset().mockResolvedValue("/Users/sam/Documents");
  vi.mocked(homeDir).mockReset().mockResolvedValue("/Users/sam");
  vi.mocked(mkdir).mockReset().mockResolvedValue(undefined);
  vi.mocked(openPath).mockReset().mockResolvedValue(undefined);
});

describe("meetingsFolderText: the path the line shows", () => {
  const TEXT: Array<[what: string, documents: string, home: string | null, root: string, text: string]> = [
    ["a Mac, Arvid Open", "/Users/sam/Documents", "/Users/sam", "Arvid", "~/Documents/Arvid"],
    ["a Mac, the team build", "/Users/sam/Documents", "/Users/sam", "arvid-capture", "~/Documents/arvid-capture"],
    ["a Mac, paths ending in /", "/Users/sam/Documents/", "/Users/sam/", "Arvid", "~/Documents/Arvid"],
    ["Windows, Arvid Open", "C:\\Users\\sam\\Documents", "C:\\Users\\sam", "Arvid", "C:\\Users\\sam\\Documents\\Arvid"],
    ["Windows, the team build", "C:\\Users\\sam\\Documents", "C:\\Users\\sam", "arvid-capture", "C:\\Users\\sam\\Documents\\arvid-capture"],
    ["Documents outside the home folder", "/Volumes/work/Documents", "/Users/sam", "Arvid", "/Volumes/work/Documents/Arvid"],
    ["a home folder that is only a prefix of the name", "/Users/samuel/Documents", "/Users/sam", "Arvid", "/Users/samuel/Documents/Arvid"],
    ["no home folder known", "/Users/sam/Documents", null, "Arvid", "/Users/sam/Documents/Arvid"],
  ];
  for (const [what, documents, home, root, text] of TEXT) {
    it(`${what}: ${text}`, () => {
      expect(meetingsFolderText(documents, home, root)).toBe(text);
    });
  }
});

describe("useMeetingsFolder", () => {
  const settle = () => act(async () => {});

  for (const root of ["Arvid", "arvid-capture"]) {
    it(`${root}: the line reads ~/Documents/${root}, and Open folder makes, then opens, ${root}/events`, async () => {
      const { result } = renderHook(() => useMeetingsFolder({ storage: { root, meetings: `${root}/events` } }));
      await settle();
      expect(result.current.text).toBe(`~/Documents/${root}`);
      act(() => { result.current.open(); });
      await vi.waitFor(() => expect(openPath).toHaveBeenCalledTimes(1));
      expect(openPath).toHaveBeenCalledWith(`/Users/sam/Documents/${root}/events`);
      expect(mkdir).toHaveBeenCalledWith(`${root}/events`, { baseDir: BaseDirectory.Document, recursive: true });
      expect(vi.mocked(mkdir).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(openPath).mock.invocationCallOrder[0]);
    });
  }

  it("no module that keeps meetings: no line, Open does nothing, nothing is read", async () => {
    for (const storage of [null, { root: "arvid-spec" }]) {
      const { result, unmount } = renderHook(() => useMeetingsFolder({ storage }));
      await settle();
      expect(result.current.text).toBeNull();
      act(() => { result.current.open(); });
      await settle();
      unmount();
    }
    expect(documentDir).not.toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
    expect(openPath).not.toHaveBeenCalled();
  });

  it("on Windows, Open folder opens the string the Upload view opens: Documents, '/', then the folder", async () => {
    vi.mocked(documentDir).mockResolvedValue("C:\\Users\\sam\\Documents");
    vi.mocked(homeDir).mockResolvedValue("C:\\Users\\sam");
    const { result } = renderHook(() => useMeetingsFolder({ storage: { root: "Arvid", meetings: "Arvid/events" } }));
    await settle();
    expect(result.current.text).toBe("C:\\Users\\sam\\Documents\\Arvid");
    act(() => { result.current.open(); });
    await vi.waitFor(() => expect(openPath).toHaveBeenCalledTimes(1));
    expect(openPath).toHaveBeenCalledWith("C:\\Users\\sam\\Documents/Arvid/events");
  });

  it("a refused open is caught (no unhandled rejection) and the line stays", async () => {
    vi.mocked(openPath).mockRejectedValueOnce(new Error("Not allowed to open path"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderHook(() => useMeetingsFolder({ storage: { root: "Arvid", meetings: "Arvid/events" } }));
    await settle();
    act(() => { result.current.open(); });
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(result.current.text).toBe("~/Documents/Arvid");
    warn.mockRestore();
  });
});
