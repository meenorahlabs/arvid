// @vitest-environment jsdom
// The main window's sidebar on its own, from made-up props. The Settings row at the bottom is a way into a window,
// never a screen: a plain button named by the Settings window's own word, in its own slot after the entries and before
// the user slot, with the gear first, never the pill or aria-current, and its click passes nothing (Settings then shows
// the section it showed last). Exactly the chosen screen carries aria-current and the pale slate pill; the other
// entries and the Settings row are the sidebar's dark warm text, with the slate focus ring. The drawn mark sits beside
// the heading, hidden from screen readers, so the heading still reads "Arvid". The version is plain 12 px text at full
// strength, last in the user slot. A busy module's badge sits inside its own entry.
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { FolderSearchIcon, MicIcon } from "lucide-react";
import { makeT } from "@/shell/i18n";
import { Sidebar } from "@/shell/Sidebar";
import { HOME_ROUTE_ID, type RoutableModule, type Route } from "@/shell/navigation";
import type { ModuleStatus } from "@/shell/contract";

const meeting = { id: "capture", title: "capture.title", icon: MicIcon, View: () => null } as unknown as RoutableModule;
const meetings = { id: "meetings", title: "meetings.title", icon: FolderSearchIcon, View: () => null } as unknown as RoutableModule;
const HOME: Route = { module: HOME_ROUTE_ID };

function draw({ route = HOME, lang = "en", statuses = new Map() }: { route?: Route; lang?: "en" | "nb"; statuses?: Map<string, ModuleStatus> } = {}) {
  const t = makeT(lang);
  const onOpenSettings = vi.fn();
  const { unmount } = render(
    <Sidebar modules={[meeting, meetings]} route={route} navigate={() => {}} statuses={statuses} appVersion="1.2.3"
      account={<span data-testid="acct">account</span>} notice={<span data-testid="note">notice</span>} t={t}
      onOpenSettings={onOpenSettings} />,
  );
  const nav = screen.getByRole("navigation", { name: t("shell.sidebar.label") });
  const entries = () => [...nav.querySelectorAll<HTMLElement>("li > button")];
  return { nav, entries, onOpenSettings, unmount };
}
const label = (b: Element) => b.children[1]?.textContent;
const has = (el: Element, cls: string) => el.classList.contains(cls);

describe("the Settings row", () => {
  it("is a button named Settings in its own slot, after the entries and before the user slot, with the gear first, and a click passes nothing", () => {
    const { nav, onOpenSettings } = draw();
    const row = within(nav).getByRole("button", { name: "Settings" });
    expect(row.getAttribute("aria-label"), "named by its visible word").toBeNull();
    expect(row.closest('[data-slot="settings"]')).not.toBeNull();
    const list = nav.querySelector("ul");
    const slot = nav.querySelector('[data-slot="user"]');
    expect(list).not.toBeNull();
    expect(slot).not.toBeNull();
    expect(row.closest("ul"), "not an entry").toBeNull();
    expect(row.closest('[data-slot="user"]'), "not in the user slot").toBeNull();
    expect(list!.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING, "after the entries").toBeTruthy();
    expect(row.compareDocumentPosition(slot!) & Node.DOCUMENT_POSITION_FOLLOWING, "before the user slot").toBeTruthy();
    const gear = row.firstElementChild!;
    expect(gear.tagName.toLowerCase()).toBe("svg");
    expect(gear.getAttribute("class")).toContain("lucide-settings");
    expect(gear.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(row);
    expect(onOpenSettings.mock.calls, "one call, with nothing passed").toEqual([[]]);
  });

  it("reads Innstillinger in Norwegian, the Settings window's own word", () => {
    const { nav } = draw({ lang: "nb" });
    const row = within(nav).getByRole("button", { name: "Innstillinger" });
    expect(row.closest('[data-slot="settings"]')).not.toBeNull();
    expect(within(nav).queryByRole("button", { name: "Settings" })).toBeNull();
  });

  it("never takes the pill or aria-current, on Home or on a module's screen", () => {
    for (const route of [HOME, { module: "capture" }, { module: "meetings" }]) {
      const { nav, unmount } = draw({ route });
      const row = within(nav).getByRole("button", { name: "Settings" });
      expect(row.hasAttribute("aria-current"), route.module).toBe(false);
      expect(has(row, "bg-sidebar-accent"), route.module).toBe(false);
      expect(nav.querySelectorAll("[aria-current]"), `exactly one chosen on ${route.module}`).toHaveLength(1);
      unmount();
    }
  });

  it("is, like an entry, a plain button Tab reaches, in the sidebar's dark ink, with the slate focus ring", () => {
    const { nav, entries } = draw();
    const row = within(nav).getByRole("button", { name: "Settings" });
    const idle = entries()[1];
    expect(label(idle)).toBe("Meeting");
    for (const b of [row, idle]) {
      const what = label(b);
      expect(b.tagName, what).toBe("BUTTON");
      expect(b.getAttribute("type"), what).toBe("button");
      expect(b.getAttribute("tabindex"), what).not.toBe("-1");
      expect(has(b, "focus-visible:ring-2") && has(b, "focus-visible:ring-sidebar-ring"), `${what}: the slate focus ring`).toBe(true);
      expect(has(b, "text-sidebar-foreground"), `${what}: the dark ink`).toBe(true);
      expect(has(b, "text-muted-foreground"), `${what}: not the faint grey`).toBe(false);
    }
  });
});

describe("the entries", () => {
  it("exactly the chosen screen carries aria-current and the pale slate pill; the others are dark warm text with no pill", () => {
    for (const [route, chosen] of [[HOME, "Home"], [{ module: "meetings" }, "Meetings"]] as const) {
      const { entries, unmount } = draw({ route });
      expect(entries().map(label)).toEqual(["Home", "Meeting", "Meetings"]);
      for (const b of entries()) {
        const on = label(b) === chosen;
        const what = `${chosen} chosen: ${label(b)}`;
        expect(b.getAttribute("aria-current"), what).toBe(on ? "page" : null);
        expect(has(b, "bg-sidebar-accent"), what).toBe(on);
        expect(has(b, on ? "text-sidebar-accent-foreground" : "text-sidebar-foreground"), what).toBe(true);
        expect(has(b, "text-muted-foreground"), what).toBe(false);
      }
      unmount();
    }
  });
});

describe("the top", () => {
  it("the heading reads Arvid in the serif; beside it the Arvid mark, a picture 32 px tall, hidden from screen readers, and no letter", () => {
    for (const lang of ["en", "nb"] as const) {
      const { nav, unmount } = draw({ lang });
      const org = nav.querySelector('[data-slot="org"]');
      expect(org, lang).not.toBeNull();
      const h1 = org!.querySelector("h1")!;
      expect(h1.textContent, lang).toBe("Arvid");
      expect(has(h1, "font-display"), lang).toBe(true);
      expect(has(h1, "font-mono"), lang).toBe(false);
      expect(org!.textContent, `${lang}: the heading is the slot's only text, no drawn letter`).toBe("Arvid");
      const pictures = [...org!.querySelectorAll("img")];
      expect(pictures, `${lang}: one picture`).toHaveLength(1);
      const mark = pictures[0];
      expect(mark.getAttribute("alt"), `${lang}: no words for screen readers`).toBe("");
      expect(mark.getAttribute("aria-hidden"), lang).toBe("true");
      expect(h1.contains(mark), `${lang}: beside the heading, not in it`).toBe(false);
      expect(mark.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING, `${lang}: before the heading`).toBeTruthy();
      expect(mark.getAttribute("src"), lang).toMatch(/src\/assets\/arvid-mark\.png$/);
      for (const cls of ["h-8", "w-auto", "shrink-0"]) expect(has(mark, cls), `${lang}: ${cls}`).toBe(true);
      const hidden = [...org!.querySelectorAll('[aria-hidden="true"]')].filter((e) => e.tagName.toLowerCase() !== "svg");
      expect(hidden, `${lang}: the mark is the slot's one hidden thing`).toEqual([mark]);
      expect(screen.getByRole("heading", { name: "Arvid" }), `${lang}: screen readers hear only Arvid`).toBe(h1);
      unmount();
    }
  });
});

describe("the bottom", () => {
  it("keeps the user slot's order, and the version is last, plain 12 px text at full strength", () => {
    const { nav } = draw();
    const slot = nav.querySelector('[data-slot="user"]')!;
    expect(slot.firstElementChild).toBe(screen.getByTestId("acct"));
    expect(screen.getByTestId("acct").nextElementSibling).toBe(screen.getByTestId("note"));
    const version = slot.lastElementChild!;
    expect(version.textContent).toBe("v1.2.3");
    expect(version.getAttribute("title")).toBe("Arvid 1.2.3");
    expect(has(version, "text-xs")).toBe(true);
    expect(has(version, "text-muted-foreground")).toBe(true);
    expect(has(version, "text-muted-foreground/70")).toBe(false);
    expect(has(version, "font-mono")).toBe(false);
  });

  it("a busy module's badge sits inside its own entry, and nowhere else", () => {
    const { nav, entries } = draw({ statuses: new Map([["capture", { busy: true, label: "live" }]]) });
    const badges = [...nav.querySelectorAll('[data-slot="status-badge"]')];
    expect(badges.map((b) => b.textContent)).toEqual(["live"]);
    const [home, meetingEntry, meetingsEntry] = entries();
    expect(label(meetingEntry)).toBe("Meeting");
    expect(meetingEntry.contains(badges[0])).toBe(true);
    expect(home.querySelector('[data-slot="status-badge"]')).toBeNull();
    expect(meetingsEntry.querySelector('[data-slot="status-badge"]')).toBeNull();
    expect(within(nav).getByRole("button", { name: "Settings" }).querySelector('[data-slot="status-badge"]')).toBeNull();
  });
});
