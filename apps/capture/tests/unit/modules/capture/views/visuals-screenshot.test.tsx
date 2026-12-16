// @vitest-environment jsdom
// The main window's image row and a screenshot (Rulings 3, 5, 7 and 8): a
// Screenshot button between Take a photo and Add image, live exactly when the
// camera is; each told answer has its line (the Screen Recording sentence with
// Open System Settings, unavailable, noImage, and today's refused notice);
// no notice, no line.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { VisualsSection } from "@/modules/capture/views/visuals";
import type { ScreenshotNotice } from "@/modules/capture/lib/screenshot";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

afterEach(() => { cleanup(); });

const DENIED = "Arvid needs Screen Recording permission to take screenshots. Switch Arvid on in System Settings → Privacy & Security → Screen & System Audio Recording. The Mac may then ask to reopen Arvid: choose Later and reopen it after this meeting, because quitting now ends the meeting.";

function row(over: { enabled?: boolean; notice?: ScreenshotNotice | null } = {}) {
  const onScreenshot = vi.fn();
  const onScreenSettings = vi.fn();
  renderInShell(
    <VisualsSection entries={[]} enabled={over.enabled ?? true} onImage={() => true} onCamera={vi.fn()}
      onScreenshot={onScreenshot} screenshotNotice={over.notice ?? null} onScreenSettings={onScreenSettings} />,
  );
  return { onScreenshot, onScreenSettings };
}
const shot = () => screen.getByRole("button", { name: "Screenshot" }) as HTMLButtonElement;

describe("the Screenshot button", () => {
  it("sits between Take a photo and Add image", () => {
    row();
    expect(screen.getAllByRole("button").map((b) => b.textContent).slice(0, 3)).toEqual(["Take a photo", "Screenshot", "Add image"]);
  });

  it("a click asks for one screenshot", () => {
    const r = row();
    fireEvent.click(shot());
    expect(r.onScreenshot).toHaveBeenCalledTimes(1);
  });

  it("is dead exactly when the camera is: outside a running meeting", () => {
    const r = row({ enabled: false });
    expect(shot().disabled).toBe(true);
    expect((screen.getByRole("button", { name: /take a photo/i }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(shot());
    expect(r.onScreenshot).not.toHaveBeenCalled();
  });
});

describe("the lines", () => {
  it("denied: the Screen Recording sentence with Open System Settings, which opens the pane", () => {
    const r = row({ notice: "denied" });
    expect(screen.getByText(DENIED)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open System Settings" }));
    expect(r.onScreenSettings).toHaveBeenCalledTimes(1);
  });

  it("unavailable: one sentence, no button", () => {
    row({ notice: "unavailable" });
    expect(screen.getByRole("status").textContent).toBe("Screenshots are not available on this computer. On Windows, Arvid needs Windows 11 and an up-to-date Snipping Tool.");
    expect(screen.queryByRole("button", { name: "Open System Settings" })).toBeNull();
  });

  it("noImage: 'The screenshot did not arrive. Try again.'", () => {
    row({ notice: "noImage" });
    expect(screen.getByRole("status").textContent).toBe("The screenshot did not arrive. Try again.");
  });

  it("refused: today's notice for an image after the meeting", () => {
    row({ notice: "refused" });
    expect(screen.getByRole("status").textContent).toBe("Not added — the meeting is no longer running");
  });

  it("no notice: no line and no Open System Settings", () => {
    row();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open System Settings" })).toBeNull();
  });

  it("the line shows also when the row is dead (a picture that came back after the end)", () => {
    row({ enabled: false, notice: "refused" });
    expect(screen.getByRole("status").textContent).toBe("Not added — the meeting is no longer running");
  });
});

describe("the words", () => {
  it("every new text has its Norwegian words (authored, not switched on)", () => {
    const table = { en: en as Record<string, string>, nb: nb as Record<string, string> };
    for (const k of ["capture.visual.screenshot", "capture.panel.screenshot", "capture.visual.screenshotDenied", "capture.visual.screenshotSettings", "capture.visual.screenshotUnavailable", "capture.visual.screenshotNoImage"]) {
      expect(table.en[k], k).toBeTruthy();
      expect(table.nb[k], k).toBeTruthy();
      expect(table.nb[k], k).not.toBe(table.en[k]);
    }
    expect(table.nb["capture.visual.screenshotNoImage"]).toBe("Skjermbildet kom ikke fram. Prøv igjen.");
  });
});
