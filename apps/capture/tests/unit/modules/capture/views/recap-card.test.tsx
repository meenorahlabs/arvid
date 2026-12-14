/* @vitest-environment jsdom */
// The end card of a Capture meeting: "Meeting saved", the length, the files
// that were saved, and why one is missing. transcript.txt is listed only when
// the meeting saved one; with none the card says no speech was heard, except
// when the meeting ended because Arvid lost the connection (that line alone
// says why). The no-speech line is a muted line in the heading block, under
// the end notice when there is one, not in the notice's yellow; with no file
// to list, no list is drawn. With no summary the length stands alone: no
// "0 languages". A caller that does not say whether a transcript was saved
// gets today's list. en and nb.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderInShell, stubShell } from "../../../../helpers/renderInShell";
import { RecapModal } from "@/modules/capture/views/recap-modal";
import { en, type MessageKey } from "@/shell/i18n/en";
import { nb } from "@/shell/i18n/nb";

const NO_SPEECH = "No speech was heard, so there is no transcript.";
const LOST = "The meeting ended because Arvid lost the connection. What was said until then is saved.";
const props = {
  folderName: "2026-12-01 0907 Weekly", durationSeconds: 101, summaries: [], sourceLang: "no",
  assists: [], onOpenAssist: vi.fn(), onClose: vi.fn(),
};
const nbT = (key: MessageKey, params?: Record<string, string | number>) =>
  (nb[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));
const nbShell = () => ({ shell: stubShell({ locale: "nb", t: nbT }) });
const card = () => screen.getByRole("dialog");

afterEach(() => { cleanup(); });

describe("the end card (en)", () => {
  it("the title and the heading say Meeting saved", () => {
    renderInShell(<RecapModal {...props} transcriptSaved={false} />);
    expect(screen.getByRole("dialog", { name: "Meeting saved" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "✓ Meeting saved" })).toBeTruthy();
    expect(card().textContent).not.toMatch(/Broadcast/);
  });

  it("a silent meeting: no transcript.txt, the no-speech line, the length alone", () => {
    renderInShell(<RecapModal {...props} transcriptSaved={false} />);
    expect(screen.getByText(NO_SPEECH)).toBeTruthy();
    expect(card().textContent).not.toContain("transcript.txt");
    expect(screen.getByText("1:41")).toBeTruthy();
    expect(card().textContent).not.toMatch(/language/i);
  });

  it("a silent meeting the server ended at the credits: the credits note and the no-speech line", () => {
    renderInShell(<RecapModal {...props} transcriptSaved={false} endReason="max_duration" creditsStop={{ limit: 0, minute: 10 }} />);
    expect(screen.getByText("Recording stopped: your credits are used up. Top up to record again.")).toBeTruthy();
    expect(screen.getByText(NO_SPEECH)).toBeTruthy();
  });

  it("the no-speech line is a muted line in the heading block, under the credits end note, not in its yellow", () => {
    renderInShell(<RecapModal {...props} transcriptSaved={false} endReason="max_duration" creditsStop={{ limit: 0, minute: 10 }} />);
    const heading = screen.getByRole("heading");
    const note = screen.getByText("Recording stopped: your credits are used up. Top up to record again.");
    const line = screen.getByText(NO_SPEECH);
    expect(line.parentElement).toBe(heading.parentElement);
    expect(note.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.className).toMatch(/\btext-xs\b/);
    expect(line.className).toMatch(/\btext-muted-foreground\b/);
    expect(line.className).not.toMatch(/yellow/);
  });

  it("a silent meeting with no summary draws no file list; a meeting with speech draws it", () => {
    const { unmount } = renderInShell(<RecapModal {...props} transcriptSaved={false} />);
    expect(card().querySelector("ul")).toBeNull();
    unmount();
    renderInShell(<RecapModal {...props} transcriptSaved />);
    expect(card().querySelector("ul")).not.toBeNull();
  });

  it("a lost connection with no transcript: the lost line alone, not the no-speech line", () => {
    renderInShell(<RecapModal {...props} transcriptSaved={false} endReason="stt_lost" />);
    expect(screen.getByText(LOST)).toBeTruthy();
    expect(screen.queryByText(NO_SPEECH)).toBeNull();
    expect(card().textContent).not.toMatch(/speech-to-text|Ended automatically/);
  });

  it("a lost connection with a transcript: the lost line and transcript.txt", () => {
    renderInShell(<RecapModal {...props} transcriptSaved endReason="stt_lost" />);
    expect(screen.getByText(LOST)).toBeTruthy();
    expect(screen.getByText("transcript.txt")).toBeTruthy();
    expect(screen.queryByText(NO_SPEECH)).toBeNull();
  });

  it("a meeting with speech: transcript.txt and each summary, and the languages as today", () => {
    renderInShell(<RecapModal {...props} transcriptSaved summaries={[{ lang: "no", text: "Kort." }, { lang: "en", text: "Short." }]} />);
    expect(screen.getByText("transcript.txt")).toBeTruthy();
    expect(screen.getByText("summary_no.txt")).toBeTruthy();
    expect(screen.getByText("summary_en.txt")).toBeTruthy();
    expect(screen.getByText("1:41 · 2 languages")).toBeTruthy();
    expect(screen.queryByText(NO_SPEECH)).toBeNull();
  });

  it("one summary: the length and one language, as today", () => {
    renderInShell(<RecapModal {...props} transcriptSaved summaries={[{ lang: "no", text: "Kort." }]} />);
    expect(screen.getByText("1:41 · 1 language")).toBeTruthy();
  });

  it("a caller that does not say whether a transcript was saved lists transcript.txt, as today", () => {
    renderInShell(<RecapModal {...props} />);
    expect(screen.getByText("transcript.txt")).toBeTruthy();
    expect(screen.queryByText(NO_SPEECH)).toBeNull();
  });
});

describe("the end card (nb)", () => {
  it("the heading, the no-speech line and the lost line in Norwegian", () => {
    const { unmount } = renderInShell(<RecapModal {...props} transcriptSaved={false} />, nbShell());
    expect(screen.getByRole("dialog", { name: "Møtet er lagret" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "✓ Møtet er lagret" })).toBeTruthy();
    expect(screen.getByText("Arvid hørte ingen tale, så det finnes ingen transkripsjon.")).toBeTruthy();
    unmount();
    renderInShell(<RecapModal {...props} transcriptSaved={false} endReason="stt_lost" />, nbShell());
    expect(screen.getByText("Møtet ble avsluttet fordi Arvid mistet forbindelsen. Det som ble sagt fram til da, er lagret.")).toBeTruthy();
  });

  it("en.ts and nb.ts hold the card's words, key for key", () => {
    const ROWS: Array<[string, string, string]> = [
      ["capture.recap.title", "Meeting saved", "Møtet er lagret"],
      ["capture.recap.heading", "✓ Meeting saved", "✓ Møtet er lagret"],
      ["capture.recap.noSpeech", NO_SPEECH, "Arvid hørte ingen tale, så det finnes ingen transkripsjon."],
      ["capture.recap.endedSttLost", LOST, "Møtet ble avsluttet fordi Arvid mistet forbindelsen. Det som ble sagt fram til da, er lagret."],
    ];
    for (const [key, words, nbWords] of ROWS) {
      expect(en[key as MessageKey], key).toBe(words);
      expect(nb[key as MessageKey], key).toBe(nbWords);
    }
  });
});

describe("the end card's frame", () => {
  const cls = (el: Element) => el.className.split(/\s+/);
  const many = ["en", "no", "de", "fr", "es", "it", "pt", "nl"].map((lang) => ({ lang, text: "x" }));

  it("is never taller than the window: a gap round it, the dialog a column with a height limit", () => {
    renderInShell(<RecapModal {...props} />);
    expect(cls(card().parentElement as HTMLElement)).toContain("p-4");
    for (const c of ["flex", "flex-col", "max-h-full", "w-full", "max-w-md"]) expect(cls(card()), c).toContain(c);
  });

  it("the backdrop covers the window; the heading and the buttons keep their height", () => {
    renderInShell(<RecapModal {...props} onOpenFolder={vi.fn()} />);
    expect(cls(card().parentElement as HTMLElement)).toEqual(expect.arrayContaining(["fixed", "inset-0"]));
    expect(cls(screen.getByRole("heading", { name: "✓ Meeting saved" }).parentElement as HTMLElement)).toContain("shrink-0");
    expect(cls(screen.getByRole("button", { name: "Close" }).parentElement as HTMLElement)).toContain("shrink-0");
  });

  it("no scroll area without rows, so a card with no files is as tall as before; with rows it has one", () => {
    renderInShell(<RecapModal {...props} transcriptSaved={false} />);
    expect(screen.queryByTestId("recap-scroll")).toBeNull();
    cleanup();
    renderInShell(<RecapModal {...props} />);
    expect(cls(screen.getByTestId("recap-scroll"))).toContain("pb-5");
    expect(cls(screen.getByRole("button", { name: "Close" }).parentElement as HTMLElement)).toContain("pt-1");
  });

  it("the heading and the buttons stay outside the one area that holds the file rows", () => {
    renderInShell(<RecapModal {...props} summaries={many as never} sourceLang="no" onOpenFolder={vi.fn()} />);
    const area = screen.getByTestId("recap-scroll");
    for (const c of ["min-h-0", "flex-1", "overflow-y-auto", "overscroll-contain"]) expect(cls(area), c).toContain(c);
    expect(area.contains(screen.getByText("transcript.txt"))).toBe(true);
    expect(area.contains(screen.getByText("summary_de.txt"))).toBe(true);
    expect(area.contains(screen.getByRole("heading", { name: "✓ Meeting saved" }))).toBe(false);
    expect(area.contains(screen.getByRole("button", { name: "Close" }))).toBe(false);
    expect(area.contains(screen.getByRole("button", { name: /Open folder/ }))).toBe(false);
  });
});
