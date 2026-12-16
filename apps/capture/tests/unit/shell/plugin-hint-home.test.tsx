// @vitest-environment jsdom
// Home's Claude line: the shell renders one muted link line after the cards section (and when no module has a card),
// with Home's own words, and no card of its own; its one button calls the opener
// Shell hands Home, which is Settings' own (`assistants.openHelp`, opening ASSISTANTS_HELP_URL = this build's page).
// Home stays display only: no Tauri import and no useShell() call in HomeView or the hint. The Norwegian is authored.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { HomeView } from "@/shell/home/HomeView";
import { makeT } from "@/shell/services";
import { nb } from "@/shell/i18n/nb";
import type { ModuleDefinition } from "@/shell/contract";
import { stubShell } from "../../helpers/renderInShell";

afterEach(cleanup);

const src = (rel: string) => fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src", rel), "utf8");
const LINK = "Use your meetings in Claude →";
const WITH_CARD = {
  id: "capture", title: "Capture", icon: () => null, View: () => null,
  home: { cards: [{ id: "c1", Component: () => <div>A module card</div> }] },
} as unknown as ModuleDefinition;

function home(modules: readonly ModuleDefinition[]) {
  const onOpenPlugin = vi.fn();
  render(<HomeView modules={modules} navigate={() => {}} servicesFor={() => stubShell()} t={makeT("en")} onOpenPlugin={onOpenPlugin} />);
  return onOpenPlugin;
}

const hintOf = () => screen.getByRole("button", { name: LINK }).closest<HTMLElement>('[data-slot="plugin-hint"]')!;

describe("Home's Claude line", () => {
  it("sits after the cards section, one line with Home's words, no heading and no card", () => {
    home([WITH_CARD]);
    const hint = hintOf();
    const cards = document.querySelector('[data-slot="home-cards"]')!;
    expect(cards.contains(hint)).toBe(false);
    expect(cards.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(hint).getAllByRole("button").map((b) => b.textContent)).toEqual([LINK]);
    expect(within(hint).queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("shows when no module has a card too", () => {
    home([]);
    expect(hintOf()).toBeTruthy();
  });

  it("its button calls the opener Home is given, once", () => {
    const onOpenPlugin = home([WITH_CARD]);
    fireEvent.click(screen.getByRole("button", { name: LINK }));
    expect(onOpenPlugin).toHaveBeenCalledTimes(1);
  });

  it("Shell hands Home Settings' own opener, and Settings opens this build's page", () => {
    expect(src("shell/Shell.tsx")).toContain("onOpenPlugin={assistants.openHelp}");
    expect(src("shell/settings/assistants.ts")).toMatch(/^export const ASSISTANTS_HELP_URL = PLUGIN\.page;$/m);
  });

  it("Home and the hint touch no disk and call no useShell()", () => {
    for (const rel of ["shell/home/HomeView.tsx", "components/blocks/plugin-hint.tsx"]) {
      const code = src(rel).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code, rel).not.toMatch(/["']@tauri-apps\//);
      expect(code, rel).not.toMatch(/\buseShell\s*\(/);
    }
  });

  it("the Norwegian words", () => {
    expect(nb["shell.home.pluginLink"]).toBe("Bruk møtene dine i Claude →");
  });
});
