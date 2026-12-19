// Arvid Staging's plugin name in the messages "Open in…" fills in (lib/assistantLink.ts): the build's plugin
// (components/blocks/plugin-page.ts, here the Staging build's) is named in each of the four forms, in English and
// Norwegian, and the longest of them, Norwegian during a meeting with "Arvid Staging" and a cut title of 120 emoji,
// stays within Rust's 600 code points and, in every row, its address within 2,000 bytes (src-tauri/src/assistant_link.rs).
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/blocks/plugin-page", () => ({ PLUGIN: { page: "https://staging.arvid.help/plugin", name: "Arvid Staging" } }));

import { ASSISTANT_KEYS, afterMessage, firstMessage } from "@/lib/assistantLink";
import { makeT } from "@/shell/services";

const EN = { t: makeT("en"), locale: "en" } as const;
const NB = { t: makeT("nb"), locale: "nb" } as const;
const AT = new Date(2026, 11, 17, 10, 5);
const NOW = new Date(2026, 11, 18, 12, 0);
const LAST_YEAR = new Date(2025, 11, 18, 10, 30);
const STARTS = { claude: 25, cowork: 22, codex: 27 } as const;
function addressBytes(start: number, text: string): number {
  let n = start;
  for (const b of new TextEncoder().encode(text)) n += b < 0x80 && /[A-Za-z0-9\-._~]/.test(String.fromCharCode(b)) ? 1 : 3;
  return n;
}
const codePoints = (s: string) => Array.from(s).length;

describe("the messages in Arvid Staging", () => {
  it("each form names the Arvid Staging plugin, in English and Norwegian", () => {
    expect(firstMessage(EN, "Weekly planning", AT))
      .toBe(`My meeting "Weekly planning" is running in Arvid. With the Arvid Staging plugin you can read what's been said and my notes, and save notes to the meeting when I ask.`);
    expect(firstMessage(NB, "", AT))
      .toBe("Møtet mitt fra torsdag 17. desember, 10:05 er i gang i Arvid. Med Arvid Staging-tillegget kan du lese det som er sagt og notatene mine, og lagre notater i møtet når jeg ber om det.");
    expect(afterMessage(EN, "", AT, NOW))
      .toBe("About my meeting from Thursday 17 December, 10:05: with the Arvid Staging plugin you can read my notes, the transcript and the summary.");
    expect(afterMessage(NB, "Ukeplanlegging", AT, NOW))
      .toBe("Om møtet mitt «Ukeplanlegging» (torsdag 17. desember, 10:05): med Arvid Staging-tillegget kan du lese notatene mine, transkripsjonen og oppsummeringen.");
  });

  it("the longest of the forms stays within 600 code points and every row's address within 2,000 bytes", () => {
    const title = "🎉".repeat(121);
    const forms = [
      firstMessage(EN, title, AT), firstMessage(NB, title, AT), firstMessage(EN, "", AT), firstMessage(NB, "", AT),
      afterMessage(EN, title, LAST_YEAR, NOW), afterMessage(NB, title, LAST_YEAR, NOW), afterMessage(EN, "", LAST_YEAR, NOW), afterMessage(NB, "", LAST_YEAR, NOW),
    ];
    for (const m of forms) {
      expect(codePoints(m)).toBeLessThanOrEqual(600);
      for (const key of ASSISTANT_KEYS) expect(addressBytes(STARTS[key], m), key).toBeLessThanOrEqual(2000);
    }
    expect(forms.map(codePoints)).toEqual([271, 272, 180, 180, 261, 263, 140, 141]);
    expect(forms.map((m) => addressBytes(0, m))).toEqual([1665, 1687, 254, 269, 1651, 1656, 194, 192]);
  });
});
