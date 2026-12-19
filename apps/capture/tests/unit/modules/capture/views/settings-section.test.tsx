// @vitest-environment jsdom
// Capture's part of Settings (views/settings-section.tsx): a part with no title of its own (it sits in Settings → Meetings) and one switch, "Open the
// transcript when a meeting starts". It shows the person's choice as stored on this computer when Settings opens and
// stores it on each flip: on unless turned off, and only a stored "0" is off. It is drawn like the dialog's other
// switches (a button with the switch role, its label as its name), which a module cannot import; there is no help
// line. Capture's module definition declares it as its Settings section, which the shell draws in registry order.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { CaptureSettingsSection } from "@/modules/capture/views/settings-section";
import { capture } from "@/modules/capture";
import { makeT } from "@/shell/services";

const KEY = "arvid-capture.transcriptOpen";
const show = (locale: "en" | "nb" = "en") =>
  renderInShell(<CaptureSettingsSection />, { shell: stubShell({ locale, t: makeT(locale) }) });
const toggle = () => screen.getByRole("switch", { name: "Open the transcript when a meeting starts" });

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

describe("Capture's part of Settings", () => {
  it("is one switch with no title of its own, named by its label; on with nothing stored", () => {
    const { container } = show();
    expect(screen.queryByText("Transcript")).toBeNull();
    expect(screen.queryByRole("group", { name: "Transcript" })).toBeNull();
    expect(screen.getAllByRole("switch")).toEqual([toggle()]);
    expect(container.textContent).toBe("Open the transcript when a meeting starts");
    expect([toggle().getAttribute("aria-checked"), toggle().textContent]).toEqual(["true", "Open the transcript when a meeting starts"]);
    expect(toggle().hasAttribute("aria-describedby"), "no help line").toBe(false);
  });

  it("a click turns it off and stores \"0\"; shown again it is off; a click turns it on and stores \"1\"", () => {
    show();
    fireEvent.click(toggle());
    expect([toggle().getAttribute("aria-checked"), localStorage.getItem(KEY)]).toEqual(["false", "0"]);
    cleanup();
    show();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle());
    expect([toggle().getAttribute("aria-checked"), localStorage.getItem(KEY)]).toEqual(["true", "1"]);
  });

  it("only a stored \"0\" shows it off: \"1\", \"garbage\", \"false\" and \"off\" show it on", () => {
    const shown = (stored: string) => {
      localStorage.setItem(KEY, stored);
      show();
      const checked = toggle().getAttribute("aria-checked");
      cleanup();
      return checked;
    };
    expect(["0", "1", "garbage", "false", "off"].map(shown)).toEqual(["false", "true", "true", "true", "true"]);
  });

  it("storage that cannot be read shows it on; a write that fails is ignored and the switch still moves", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    show();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  it("in Norwegian: Åpne transkripsjonen når et møte starter, and no title Transkripsjon", () => {
    show("nb");
    expect(screen.getByRole("switch", { name: "Åpne transkripsjonen når et møte starter" })).toBeTruthy();
    expect(screen.queryByText("Transkripsjon")).toBeNull();
  });

  it("Capture's module definition declares it as its one Settings part, in the Meetings section", () => {
    expect(capture.settings).toEqual({ Section: CaptureSettingsSection, section: "meetings" });
  });
});
