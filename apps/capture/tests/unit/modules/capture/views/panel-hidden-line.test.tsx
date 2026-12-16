// @vitest-environment jsdom
// The meeting view's line while the person has the panel hidden: one sentence, a Show panel button, and the
// shortcut only when the system holds it. Both tables carry every text.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { PanelHiddenLine, PanelKeyRefusedLine } from "@/modules/capture/views/panel-hidden";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

afterEach(() => { cleanup(); });

describe("the panel is hidden line", () => {
  it("says so, with a Show panel button that asks once and the shortcut named", () => {
    const onShow = vi.fn();
    renderInShell(<PanelHiddenLine onShow={onShow} shortcut="⇧⌘1" />);
    expect(screen.getByRole("status").textContent).toBe("The panel is hidden.Show panelShortcut: ⇧⌘1");
    fireEvent.click(screen.getByRole("button", { name: "Show panel" }));
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it("names no shortcut when the system holds none", () => {
    renderInShell(<PanelHiddenLine onShow={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("The panel is hidden.Show panel");
  });

  it("a refused key is named in one line that says the Hide button still works", () => {
    renderInShell(<PanelKeyRefusedLine shortcut="Ctrl+Shift+1" />);
    expect(screen.getByRole("status").textContent).toBe("The panel shortcut Ctrl+Shift+1 is in use by another app. The Hide button still works.");
  });

  it("every text is in English and Norwegian", () => {
    for (const k of ["capture.panel.hide", "capture.panel.hideKey", "capture.panelHidden.line", "capture.panelHidden.show", "capture.panelHidden.key", "capture.panelHidden.refused"] as const) {
      expect(en[k], k).toBeTruthy();
      expect(nb[k], k).toBeTruthy();
    }
  });
});
