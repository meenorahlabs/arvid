/* @vitest-environment jsdom */
// The main-window affordance for visual context (MEE-214 slice 1): a file
// picker and ⌘V paste while a meeting is running, and the list of what was
// added with its status. Pure display over the Activity's `addImage` — the
// section acquires bytes and hands them over; it writes nothing itself.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { VisualsSection } from "@/modules/capture/views/visuals";
import type { VisualEntry } from "@/modules/capture/lib/visualContext";

afterEach(() => cleanup());

const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47];
const png = () => new File([new Uint8Array(PNG_BYTES)], "shot.png", { type: "image/png" });

/** A native paste event carrying `files`, the way WebKit delivers a copied
 *  screenshot. jsdom has no DataTransfer constructor, so the property is
 *  defined by hand. */
function paste(files: File[]) {
  const ev = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", { value: { files } });
  document.dispatchEvent(ev);
  return ev;
}
const tick = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

const entry = (over: Partial<VisualEntry>): VisualEntry => ({
  id: "v", file: "photo_01.png", takenAt: new Date(2026, 8, 8, 10, 31, 4), source: "paste", status: "pending", ...over,
});

describe("VisualsSection — taking an image in", () => {
  it("the file picker hands the file's bytes and mime over as source \"file\"", async () => {
    const onImage = vi.fn(() => true);
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={onImage} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.getAttribute("accept")!.split(",").sort()).toEqual(["image/jpeg", "image/png"]);
    Object.defineProperty(input, "files", { value: [png()], configurable: true });
    fireEvent.change(input);
    await tick();
    expect(onImage).toHaveBeenCalledTimes(1);
    const [bytes, mime, source] = onImage.mock.calls[0];
    expect(Array.from(bytes as Uint8Array)).toEqual(PNG_BYTES);
    expect(mime).toBe("image/png");
    expect(source).toBe("file");
  });

  it("a pasted image anywhere in the window is taken as source \"paste\", and the paste is consumed", async () => {
    const onImage = vi.fn(() => true);
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={onImage} />);
    const ev = paste([png()]);
    await tick();
    expect(ev.defaultPrevented).toBe(true);
    expect(onImage).toHaveBeenCalledTimes(1);
    expect(onImage.mock.calls[0][1]).toBe("image/png");
    expect(onImage.mock.calls[0][2]).toBe("paste");
  });

  it("the camera button asks the Activity to open its viewfinder — this section never touches a camera", async () => {
    // Acquiring a camera HERE would be main's own webview, which is safe; the
    // sheet still belongs to the Activity, because the panel's button raises
    // the same one and the View is unmounted on Hjem.
    const onCamera = vi.fn();
    const onImage = vi.fn(() => true);
    renderInShell(<VisualsSection onCamera={onCamera} entries={[]} enabled onImage={onImage} />);
    fireEvent.click(screen.getByRole("button", { name: /take a photo/i }));
    expect(onCamera).toHaveBeenCalledTimes(1);
    expect(onImage).not.toHaveBeenCalled();
  });

  it("the camera is the strip's lead action: first, ahead of Add image, amber, and the only one with an icon", async () => {
    // MEE-229: the row shipped with the camera last, unfilled and iconless, and
    // it was missed. Order + fill + icon are the whole affordance here — the two
    // buttons carry no other difference, so each is pinned.
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={() => true} />);
    const camera = screen.getByRole("button", { name: /take a photo/i });
    const add = screen.getByRole("button", { name: /add image/i });
    expect(camera.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(camera.querySelector("svg")).not.toBeNull();
    expect(add.querySelector("svg")).toBeNull();
    expect(camera.dataset.variant).toBe("default");
    expect(add.dataset.variant).toBe("outline");
  });

  it("no meeting running: the camera button is disabled too", async () => {
    const onCamera = vi.fn();
    renderInShell(<VisualsSection onCamera={onCamera} entries={[]} enabled={false} onImage={() => true} />);
    const button = screen.getByRole("button", { name: /take a photo/i }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onCamera).not.toHaveBeenCalled();
  });

  it("a paste with no image is left alone — text pasted into the notes must keep working", async () => {
    const onImage = vi.fn(() => true);
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={onImage} />);
    const none = paste([]);
    const text = paste([new File(["hello"], "a.txt", { type: "text/plain" })]);
    await tick();
    expect(none.defaultPrevented).toBe(false);
    expect(text.defaultPrevented).toBe(false);
    expect(onImage).not.toHaveBeenCalled();
  });

  it("disabled (no meeting running): the button is disabled and a paste is ignored", async () => {
    const onImage = vi.fn(() => true);
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled={false} onImage={onImage} />);
    expect((screen.getByRole("button", { name: /add image/i }) as HTMLButtonElement).disabled).toBe(true);
    const ev = paste([png()]);
    await tick();
    expect(ev.defaultPrevented).toBe(false);
    expect(onImage).not.toHaveBeenCalled();
  });

  it("an image this slice does not take (a GIF) is told, not swallowed — paste and picker alike", async () => {
    const onImage = vi.fn(() => true);
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={onImage} />);
    const gif = new File([new Uint8Array([0x47, 0x49, 0x46])], "a.gif", { type: "image/gif" });
    paste([gif]);
    await tick();
    expect(onImage).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("not a supported image");

    // The picker's `accept` is a hint the user can override.
    cleanup();
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={onImage} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [gif], configurable: true });
    fireEvent.change(input);
    await tick();
    expect(onImage).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("not a supported image");
  });

  it("a file that cannot be read (moved between pick and read) is told, not swallowed", async () => {
    const onImage = vi.fn(() => true);
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={onImage} />);
    const gone = png();
    Object.defineProperty(gone, "arrayBuffer", { value: () => Promise.reject(new Error("ENOENT")) });
    paste([gone]);
    await tick();
    expect(onImage).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("could not read");
  });

  it("addImage refusing — the paste whose bytes were still being read when the meeting ended — is told, and the next success clears it", async () => {
    const onImage = vi.fn(() => true).mockReturnValueOnce(false);
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={onImage} />);
    paste([png()]);
    await tick();
    expect(onImage).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toContain("not added");

    paste([png()]);
    await tick();
    expect(onImage).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("the paste listener is removed on unmount", async () => {
    const onImage = vi.fn(() => true);
    const { unmount } = renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={onImage} />);
    unmount();
    paste([png()]);
    await tick();
    expect(onImage).not.toHaveBeenCalled();
  });
});

describe("VisualsSection — what was added", () => {
  it("lists each entry with its time, file and status: describing, the text, unavailable, failed", () => {
    renderInShell(
      <VisualsSection
        enabled
        onCamera={vi.fn()}
        onImage={() => true}
        entries={[
          entry({ id: "a", file: "photo_01.png", status: "pending" }),
          entry({ id: "b", file: "photo_02.jpg", status: "described", text: "A bench with a torque wrench." }),
          entry({ id: "c", file: "photo_03.png", status: "failed", failure: "unavailable" }),
          entry({ id: "d", file: "photo_04.png", status: "failed", failure: "failed" }),
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0].textContent).toContain("10:31");
    expect(items[0].textContent).toContain("photo_01.png");
    expect(items[0].textContent).toContain("describing…");
    expect(items[1].textContent).toContain("A bench with a torque wrench.");
    expect(items[2].textContent).toContain("no description — not available");
    expect(items[3].textContent).toContain("no description — failed");
  });

  it("renders no list when there is nothing to show", () => {
    renderInShell(<VisualsSection onCamera={vi.fn()} entries={[]} enabled onImage={() => true} />);
    expect(screen.queryByRole("list")).toBeNull();
  });
});
