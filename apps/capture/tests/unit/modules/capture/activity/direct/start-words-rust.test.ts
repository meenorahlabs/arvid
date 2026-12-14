// The lines the dispatcher keeps or translates are Rust's own, word for word:
// the three plain account lines `arvid_account_get` can answer, and the four
// live-start lines of `ai_live_start`. A Rust line reworded without the page's
// list would fall to the one-line answer (the account) or stay English (the own
// cloud), so both lists are pinned against the Rust source here. Rust's other
// account refusals are not in the list.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CLOUD_START_LINES, PLAIN_ACCOUNT_LINES } from "@/modules/capture/activity/direct/useAccountConnection";
import { en, type MessageKey } from "@/shell/i18n/en";

const rust = (file: string) => fs.readFileSync(fileURLToPath(new URL(`../../../../../../src-tauri/src/${file}`, import.meta.url)), "utf8");

describe("the dispatcher's lists are Rust's own strings", () => {
  it("the three plain account lines, each a string literal of arvid_account.rs", () => {
    const src = rust("arvid_account.rs");
    expect([...PLAIN_ACCOUNT_LINES].sort()).toEqual([
      "No Arvid account is set up",
      "The Arvid account key is missing. Import the setup file again",
      "This computer is not connected to the Arvid account. Press Connect in Settings",
    ]);
    for (const line of PLAIN_ACCOUNT_LINES) expect(src, line).toContain(`"${line}"`);
  });

  it("Rust's other account refusals are not kept as they are", () => {
    for (const line of ["Direct mode is off", "Only the main window can start a meeting", "The account could not be read"]) {
      expect(rust("arvid_account.rs"), line).toContain(`"${line}"`);
      expect(PLAIN_ACCOUNT_LINES, line).not.toContain(line);
    }
  });

  it("the four live-start lines, each a string literal of ai/commands.rs and en.ts's words under its key", () => {
    const src = rust("ai/commands.rs");
    const rows = Object.entries(CLOUD_START_LINES);
    expect(rows.map(([, key]) => key).sort()).toEqual([
      "capture.start.azureBusy", "capture.start.azureSetup", "capture.start.googleBusy", "capture.start.googleSetup",
    ]);
    for (const [line, key] of rows) {
      expect(src, line).toContain(`"${line}"`);
      expect(en[key as MessageKey], key).toBe(line);
    }
  });
});
