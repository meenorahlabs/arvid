// @vitest-environment jsdom
// The language names after a meeting: the recap, the card that says the meeting is saved, and the last meeting on Home.
// Each shows every language of the list by its name in the app's language, never by its code; the files keep the code.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import type { ReactElement } from "react";
import { CaptureContext } from "@/modules/capture/activity/context";
import { APP_LANGUAGES } from "@/modules/capture/lib/languages";
import { LastMeetingCard } from "@/modules/capture/views/home-cards";
import { RecapView } from "@/modules/capture/views/recap";
import { RecapModal } from "@/modules/capture/views/recap-modal";
import { en } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";
import type { Translate } from "@/shell/services";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";

afterEach(() => { cleanup(); });

const summaries = APP_LANGUAGES.map((l) => ({ lang: l.code, text: "Text." }));
/** The words of one table; a sentence about a language is only the language's name. */
const words = (table: object) => ((key: string, p?: Record<string, unknown>) =>
  p && "language" in p ? String(p.language) : ((table as Record<string, string>)[key] ?? (en as Record<string, string>)[key])) as Translate;

/** What `read` finds on the screen, in English and then in Norwegian. */
function shown(ui: ReactElement, read: () => Array<string | null | undefined>) {
  return [en, nb].map((table) => {
    renderInShell(ui, { shell: stubShell({ t: words(table) }) });
    const found = read();
    cleanup();
    return found;
  });
}
const all = (selector: string) => [...document.querySelectorAll(selector)].map((e) => e.textContent);
const NAMES = [en, nb].map((table) => APP_LANGUAGES.map((l) => (table as Record<string, string>)[l.key]));

describe("the language names after a meeting", () => {
  it("the recap", () => {
    expect(shown(<RecapView summaries={summaries} sourceLang="" folderName={null} />, () => all("article header"))).toEqual(NAMES);
  });

  it("the card that says the meeting is saved; its files keep the code", () => {
    const card = (
      <RecapModal folderName="f" durationSeconds={1} summaries={summaries} sourceLang="" transcriptSaved={false} assists={[]} onOpenAssist={() => {}} onClose={() => {}} />
    );
    expect(shown(card, () => all("li span:last-child"))).toEqual(NAMES);
    const files = APP_LANGUAGES.map((l) => `summary_${l.code}.txt`);
    expect(shown(card, () => all("li span:first-child"))).toEqual([files, files]);
  });

  it("the last meeting on Home", () => {
    const session = { meetingOver: true, folderName: "f", startedAt: null, durationSeconds: 0, captions: { summaries }, yourLang: "", syncStatus: "idle", openFolder: async () => {} };
    expect(shown(<CaptureContext.Provider value={session as never}><LastMeetingCard /></CaptureContext.Provider>, () => all("article p:first-child"))).toEqual(NAMES);
  });
});
