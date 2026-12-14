// @vitest-environment jsdom
// The meeting's own words find their direction from the words themselves (dir="auto"), so Arabic reads from the right: the
// live text, the small window, the recap and the last meeting on Home. Nothing else has a direction: not the tag before a
// line, not a heading, not the page. Each test compares every element that has one, with its text.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import type { ReactElement } from "react";
import { CaptureContext } from "@/modules/capture/activity/context";
import { PanelTranscript } from "@/modules/capture/panel/PanelTranscript";
import { CaptionsSection } from "@/modules/capture/views/captions";
import { LastMeetingCard } from "@/modules/capture/views/home-cards";
import { RecapView } from "@/modules/capture/views/recap";
import { makeT } from "@/shell/services";
import { renderInShell } from "../../../../helpers/renderInShell";

/** With a number, a name in Latin letters and a full stop. */
const ARABIC = "اتفقنا على 3 عقود مع Acme.";
const FORMING = "ثم نتحدث";
const LINES = [
  { kind: "source", text: ARABIC, ts: 1, speaker: "them" },
  { kind: "source", text: `Yes. ${ARABIC}`, ts: 2 },
  { kind: "translation", text: "We agreed on 3 contracts.", ts: 3, lang: "en" },
];
const SUMMARIES = [{ lang: "en", text: `${ARABIC}\n\n${FORMING}:\n- ${ARABIC}` }, { lang: "no", text: "Vi ble enige." }];

afterEach(() => { cleanup(); });
function directions(ui: ReactElement) {
  const { container } = renderInShell(ui);
  return [...container.querySelectorAll("[dir]")].map((e) => [e.getAttribute("dir"), e.textContent]);
}
const auto = (...texts: string[]) => texts.map((t) => ["auto", t]);

describe("the direction of the meeting's words", () => {
  it("the live text: the words of each line and of the line being formed, without the tag before them", () => {
    const captions = { source: { text: FORMING, isFinal: false }, history: LINES, sttDegraded: false };
    expect(directions(<CaptionsSection captions={captions as never} isLive />)).toEqual(auto(...LINES.map((l) => l.text), FORMING));
  });

  it("the small window: the same", () => {
    expect(directions(<PanelTranscript tail={LINES as never} interim={{ text: FORMING } as never} t={makeT("en")} />)).toEqual(auto(...LINES.map((l) => l.text), FORMING));
  });

  it("the recap: each summary, without its heading", () => {
    expect(directions(<RecapView summaries={SUMMARIES} sourceLang="en" folderName="f" />)).toEqual(auto(...SUMMARIES.map((s) => s.text)));
  });

  it("the last meeting on Home: each summary, without its heading", () => {
    const session = { meetingOver: true, folderName: "f", startedAt: null, durationSeconds: 0, captions: { summaries: SUMMARIES }, yourLang: "en", syncStatus: "idle", openFolder: async () => {} };
    expect(directions(<CaptureContext.Provider value={session as never}><LastMeetingCard /></CaptureContext.Provider>)).toEqual(auto(...SUMMARIES.map((s) => s.text)));
  });
});
