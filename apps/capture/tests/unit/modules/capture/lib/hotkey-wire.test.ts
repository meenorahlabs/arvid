// The shortcut's two ends name the same things (Ruling 5): the event Rust
// emits to main on a press is the one main listens for, and the two commands
// main invokes are the ones lib.rs registers. Read from the Rust source, as
// platform-arms.test.ts reads it, so a rename on one side turns this red
// instead of leaving a key that presses nothing.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HOTKEY_EVENT, HOTKEY_REGISTER, HOTKEY_UNREGISTER } from "@/modules/capture/lib/hotkey";

const TAURI_SRC = fileURLToPath(new URL("../../../../../src-tauri/src", import.meta.url));
const read = (file: string) => fs.readFileSync(path.join(TAURI_SRC, file), "utf8");

describe("the shortcut's wire", () => {
  it("Rust's press event is the one main listens for", () => {
    const m = read("hotkey/mod.rs").match(/pub\(crate\) const PRESS_EVENT: &str = "([^"]+)";/);
    expect(m?.[1]).toBe(HOTKEY_EVENT);
    expect(HOTKEY_EVENT).toBe("hotkey:screenshot");
  });

  it("the two commands main invokes are registered in lib.rs", () => {
    const lib = read("lib.rs");
    expect(lib).toContain(`hotkey::${HOTKEY_REGISTER},`);
    expect(lib).toContain(`hotkey::${HOTKEY_UNREGISTER},`);
  });
});
