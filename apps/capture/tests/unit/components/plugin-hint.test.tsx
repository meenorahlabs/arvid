// @vitest-environment jsdom
// The Claude hint (src/components/blocks/plugin-hint.tsx), one muted line at the bottom of Home and under the Meetings
// search box (one button). It is pure display: the words and the one action come in as props; the block imports no Tauri, shell or module code, holds
// no address and opens nothing itself, and has no close button and no badge. Each click calls `onOpen` once.
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { PluginHint } from "@/components/blocks/plugin-hint";

afterEach(cleanup);

const SOURCE = fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/components/blocks/plugin-hint.tsx"), "utf8");
const specifiers = (s: string) => [...s.matchAll(/\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? m[2]);

describe("the Claude hint", () => {
  it("one button with its words, no heading, that calls onOpen once", () => {
    const onOpen = vi.fn();
    const { container } = render(<PluginHint link="Search your meetings with Claude →" onOpen={onOpen} />);
    const hint = container.querySelector<HTMLElement>('[data-slot="plugin-hint"]')!;
    expect(within(hint).queryByRole("heading")).toBeNull();
    const buttons = within(hint).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Search your meetings with Claude →"]);
    fireEvent.click(buttons[0]);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("is pure display: no Tauri, shell or module import, no address, nothing opened by itself", () => {
    expect(specifiers(SOURCE).filter((s) => /^@tauri-apps\/|^@\/shell\/|^@\/modules\/|^@\/App/.test(s))).toEqual([]);
    expect(SOURCE).not.toMatch(/openUrl|window\.open|href=|https?:\/\//);
  });
});
