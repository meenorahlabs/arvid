// @vitest-environment jsdom
// A screenshot shortcut the system refused (Ruling 5): the meeting view's
// image row says so in one line naming the key, after the screenshot's own
// line, and the Screenshot button goes on working beside it. With no refused
// key there is no line. While the key is registered the Screenshot button
// names it in its title, so the user can find it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { VisualsSection } from "@/modules/capture/views/visuals";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

afterEach(() => { cleanup(); });

const line = (key: string) => `The screenshot shortcut ${key} is in use by another app. The Screenshot button still works.`;

function row(over: { refused?: string | null; notice?: "noImage" | null; shortcutKey?: string | null } = {}) {
  const onScreenshot = vi.fn();
  renderInShell(
    <VisualsSection entries={[]} enabled onImage={() => true} onCamera={vi.fn()} onScreenshot={onScreenshot}
      screenshotNotice={over.notice ?? null} shortcutRefused={over.refused ?? null} shortcutKey={over.shortcutKey ?? null} />,
  );
  return { onScreenshot };
}

describe("a refused shortcut", () => {
  it("one line names the key the system refused", () => {
    row({ refused: "⇧⌘2" });
    expect(screen.getByRole("status").textContent).toBe(line("⇧⌘2"));
  });

  it("the Screenshot button goes on working beside it", () => {
    const r = row({ refused: "Ctrl+Shift+2" });
    const shot = screen.getByRole("button", { name: "Screenshot" }) as HTMLButtonElement;
    expect(shot.disabled).toBe(false);
    fireEvent.click(shot);
    expect(r.onScreenshot).toHaveBeenCalledTimes(1);
  });

  it("it is its own line, after the screenshot's own", () => {
    row({ refused: "Ctrl+Shift+2", notice: "noImage" });
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual([
      "The screenshot did not arrive. Try again.",
      line("Ctrl+Shift+2"),
    ]);
  });

  it("no refused key: no line", () => {
    row();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/screenshot shortcut/)).toBeNull();
  });

  it("the words, in English and Norwegian, with the key as {key}", () => {
    expect(en["capture.visual.shortcutRefused"]).toBe("The screenshot shortcut {key} is in use by another app. The Screenshot button still works.");
    expect(nb["capture.visual.shortcutRefused"]).toBe("Snarveien for skjermbilde, {key}, brukes av et annet program. Skjermbilde-knappen virker fortsatt.");
    expect(en["capture.visual.screenshotShortcut"]).toBe("Screenshot shortcut: {key}");
    expect(nb["capture.visual.screenshotShortcut"]).toBe("Snarvei for skjermbilde: {key}");
  });
});

describe("the registered key on the button", () => {
  it("while the key is registered the Screenshot button names it in its title, and only then", () => {
    row({ shortcutKey: "⇧⌘2" });
    const shot = () => screen.getByRole("button", { name: "Screenshot" }) as HTMLButtonElement;
    expect(shot().title).toBe("Screenshot shortcut: ⇧⌘2");
    cleanup();
    row();
    expect(shot().hasAttribute("title")).toBe(false);
  });
});
