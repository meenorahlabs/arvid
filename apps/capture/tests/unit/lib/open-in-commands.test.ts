// The one webview file that names the two commands of "Open in…" (lib/openInCommands.ts): `assistant_links_get`, asked
// with no arguments, and `assistant_open` with `{ app, text }`. It hands back what Rust answers, as it is, and a
// refusal as the rejection it is: the places that use it read the answer strictly and drop a refusal.
// `openInCommands` goes through Tauri's invoke; a test or a place gives its own through `openInCommandsOver`.
import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => ["claude"]));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { openInCommands, openInCommandsOver } from "@/lib/openInCommands";

afterEach(() => { vi.clearAllMocks(); });

describe("the two commands", () => {
  it("links asks assistant_links_get with no arguments, open asks assistant_open with the key and the text, and each hands back the answer", async () => {
    const own = vi.fn(async (cmd: string, _args?: Record<string, unknown>): Promise<unknown> => (cmd === "assistant_links_get" ? ["claude", "codex"] : null));
    const c = openInCommandsOver(own);
    await expect(c.links()).resolves.toEqual(["claude", "codex"]);
    await expect(c.open("cowork", 'About my meeting "Weekly planning"')).resolves.toBeNull();
    expect(own.mock.calls).toEqual([["assistant_links_get"], ["assistant_open", { app: "cowork", text: 'About my meeting "Weekly planning"' }]]);
  });

  it("a refusal comes back as the rejection it is, for the place to drop", async () => {
    const c = openInCommandsOver(vi.fn(async () => { throw "off"; }));
    await expect(c.open("claude", "x")).rejects.toBe("off");
    await expect(c.links()).rejects.toBe("off");
  });

  it("openInCommands goes through Tauri's invoke", async () => {
    await expect(openInCommands.links()).resolves.toEqual(["claude"]);
    await openInCommands.open("codex", "x");
    expect(invoke.mock.calls).toEqual([["assistant_links_get"], ["assistant_open", { app: "codex", text: "x" }]]);
  });
});
