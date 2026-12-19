// @vitest-environment jsdom
// PanelView is props-driven and holds no meeting state of its own (main owns
// all of it), so the whole panel UI is testable standalone — no Tauri, no
// event listeners, no pipeline. These tests pin what the operator's glance at
// a 320px strip beside a Zoom window has to answer: which meeting, how long,
// what was just said, is this thing still connected — and the three actions
// the panel is allowed to take (stop, note, image), including the fact that
// ALL go dead when contact with main is lost, because a click that main will
// never hear is worse than a disabled button.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { PanelView } from "@/modules/capture/panel/PanelView";
import { makeT } from "@/shell/services";
import type { PanelLine, PanelNote, PanelSnapshot, PanelVisual, VisualSendOutcome, VisualSource } from "@/modules/capture/lib/panelBridge";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function snap(overrides: Partial<PanelSnapshot> = {}): PanelSnapshot {
  return {
    v: 1,
    origin: "o",
    seq: 1,
    sentAt: 0,
    phase: "live",
    legStatus: { you: true, them: true },
    degradedLegs: { you: false, them: false, unattributed: false },
    micMuted: false,
    dual: false,
    startedAt: null,
    name: "Standup",
    eventId: "e1",
    interim: null,
    tail: [],
    notes: [],
    visuals: [],
    imagesOpen: true,
    assistEnabled: true,
    assists: [],
    ...overrides,
  };
}

function visual(id: string, over: Partial<PanelVisual> = {}): PanelVisual {
  return { id, file: `photo_${id}.png`, at: new Date(2026, 8, 8, 10, 31).toISOString(), source: "paste", status: "pending", ...over };
}

const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47];
const png = () => new File([new Uint8Array(PNG_BYTES)], "shot.png", { type: "image/png" });
const gif = () => new File([new Uint8Array([0x47, 0x49, 0x46])], "a.gif", { type: "image/gif" });

/** A native paste event carrying `files`, the way WebKit delivers a copied
 *  screenshot. jsdom has no DataTransfer constructor, so the property is
 *  defined by hand. */
function paste(files: File[]) {
  const ev = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", { value: { files } });
  document.dispatchEvent(ev);
  return ev;
}
/** Pick a file through the hidden input. */
function pick(file: File) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
}
const tick = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

function note(id: string, text: string, at: Date = new Date(2026, 8, 4, 9, 5)): PanelNote {
  return { id, at: at.toISOString(), text };
}

const spoken: PanelLine = { kind: "source", text: "said aloud", ts: 1 };

function setup(over: Partial<Parameters<typeof PanelView>[0]> = {}) {
  const onStop = vi.fn();
  const onNote = vi.fn();
  const onVisual = vi.fn(async (_b: Uint8Array, _m: string, _s: VisualSource): Promise<VisualSendOutcome> => "ok");
  const onCamera = vi.fn();
  const onAsk = vi.fn();
  const onOpenAssist = vi.fn();
  const onShowMain = vi.fn();
  const onMoveDisplay = vi.fn();
  const onKeyboard = vi.fn();
  const utils = render(
    <PanelView
      snapshot={snap()}
      stale={false}
      elapsedSeconds={0}
      t={makeT("en")}
      onStop={onStop}
      onNote={onNote}
      onVisual={onVisual}
      onCamera={onCamera}
      onAsk={onAsk}
      onOpenAssist={onOpenAssist}
      onShowMain={onShowMain}
      onMoveDisplay={onMoveDisplay}
      onKeyboard={onKeyboard}
      {...over}
    />,
  );
  return { onStop, onNote, onVisual, onCamera, onAsk, onOpenAssist, onShowMain, onMoveDisplay, onKeyboard, ...utils };
}

const stopButton = () =>
  screen.getByRole("button", { name: /^stop$/i }) as HTMLButtonElement;
const noteInput = () => screen.getByLabelText("Quick note") as HTMLInputElement;
const addButton = () => screen.getByRole("button", { name: /add image/i }) as HTMLButtonElement;
const cameraButton = () => screen.getByRole("button", { name: /take a photo/i }) as HTMLButtonElement;
const tab = (name: RegExp) => screen.getByRole("tab", { name });

describe("PanelView", () => {
  it("1. shows the meeting name, the elapsed clock, the newest transcript line and the interim line under its original · not final yet tag", () => {
    setup({
      snapshot: snap({
        tail: [
          { kind: "source", text: "first thing said", ts: 1 },
          { kind: "translation", text: "newest line", ts: 2, lang: "en" },
        ],
        interim: { text: "still forming" },
      }),
      elapsedSeconds: 725,
    });

    expect(screen.getByText("Standup")).toBeTruthy();
    // Zero-padded HH:MM:SS — the panel clock, not m:ss.
    expect(screen.getByText("00:12:05")).toBeTruthy();
    expect(screen.getByText("newest line")).toBeTruthy();
    // The interim sits BESIDE its tag, in the same line, so it reads as one
    // forming utterance rather than a stray word.
    const tag = screen.getByText("original · not final yet");
    expect(tag.parentElement?.textContent).toContain("still forming");
  });

  it("2. the stop control matches the phase: Cancel while starting, Stop while live, absent once ended", () => {
    setup({ snapshot: snap({ phase: "starting" }) });
    expect(screen.getByText("Starting…")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^cancel$/i })).toBeTruthy();
    cleanup();

    setup({ snapshot: snap({ phase: "live" }) });
    expect(screen.getByRole("button", { name: /^stop$/i })).toBeTruthy();
    expect(screen.queryByText("Starting…")).toBeNull();
    cleanup();

    // Nothing left to stop — offering a button that cannot act is a lie.
    setup({ snapshot: snap({ phase: "ended" }) });
    expect(screen.queryByRole("button", { name: /^stop$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^cancel$/i })).toBeNull();
  });

  it("3. going stale announces the lost contact and disables both main-bound actions", () => {
    setup({ stale: true });
    const banner = screen.getByRole("status");
    expect(banner.textContent).toContain("Lost contact with Arvid's main window");
    // Main is not listening: a stop or a note pressed now would vanish.
    expect(stopButton().disabled).toBe(true);
    fireEvent.click(tab(/notes/i));
    expect(noteInput().disabled).toBe(true);
    cleanup();

    setup({ stale: false });
    expect(screen.queryByRole("status")).toBeNull();
    expect(stopButton().disabled).toBe(false);
    fireEvent.click(tab(/notes/i));
    expect(noteInput().disabled).toBe(false);
  });

  it("4. on Notes, Enter sends a quick note and clears the field; a blank note sends nothing", () => {
    const { onNote } = setup();
    fireEvent.click(tab(/notes/i));
    const input = noteInput();

    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onNote).toHaveBeenCalledTimes(1);
    expect(onNote).toHaveBeenCalledWith("hello");
    expect(input.value).toBe("");
    // No local echo: the list main sends back in the next snapshot is the
    // receipt, so the panel never holds a note main does not have.
    expect(screen.queryByText("hello")).toBeNull();

    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onNote).toHaveBeenCalledTimes(1);
  });

  it("5. a dual meeting shows both leg dots; a mono meeting shows only the you dot", () => {
    const { container } = setup({ snapshot: snap({ dual: true }) });
    expect(container.querySelectorAll("[data-leg]").length).toBe(2);
    expect(screen.getByText("Your microphone: working")).toBeTruthy();
    expect(screen.getByText("The call's sound: working")).toBeTruthy();
    cleanup();

    // There IS no them leg in a mono meeting — a second dot would invent one.
    const mono = setup({ snapshot: snap({ dual: false }) });
    expect(mono.container.querySelectorAll("[data-leg]").length).toBe(1);
    expect(screen.getByText("Your microphone: working")).toBeTruthy();
    expect(screen.queryByText("The call's sound: working")).toBeNull();
  });

  // MEE-227: with main closed the panel is the ONLY surface that can say the
  // OS took the mic — and only the you dot, since `them` is the system tap.
  it("5b. a muted mic marks the YOU dot muted and never invents a them mute", () => {
    const { container } = setup({ snapshot: snap({ dual: true, micMuted: true }) });
    const byLeg = Object.fromEntries(
      Array.from(container.querySelectorAll("[data-leg]")).map(
        (d) => [(d as HTMLElement).dataset.leg, (d as HTMLElement).dataset.state],
      ),
    );
    expect(byLeg).toEqual({ you: "muted", them: "ok" });
  });

  it("6. before the first snapshot it only says it is connecting — nothing to act on yet", () => {
    setup({ snapshot: null });
    expect(screen.getByText("Connecting to Arvid…")).toBeTruthy();
    expect(screen.queryAllByRole("button").length).toBe(0);
    expect(screen.queryByLabelText("Quick note")).toBeNull();
  });

  it("7. clicking Stop asks main to stop, once", () => {
    const { onStop } = setup();
    fireEvent.click(screen.getByRole("button", { name: /^stop$/i }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("8. the two window controls each fire their own handler, once", () => {
    const { onShowMain, onMoveDisplay } = setup();

    fireEvent.click(screen.getByRole("button", { name: /show arvid/i }));
    expect(onShowMain).toHaveBeenCalledTimes(1);
    expect(onMoveDisplay).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /back to the screen edge/i }));
    expect(onMoveDisplay).toHaveBeenCalledTimes(1);
    expect(onShowMain).toHaveBeenCalledTimes(1);
  });

  it("9. the window controls survive going stale — they are exactly what a lost panel needs", () => {
    const { onShowMain, onMoveDisplay } = setup({ stale: true });

    // These go to Rust, not main, so main being unreachable is irrelevant —
    // and "Show Arvid" is the recovery the operator reaches for.
    const show = screen.getByRole("button", { name: /show arvid/i }) as HTMLButtonElement;
    const move = screen.getByRole("button", {
      name: /back to the screen edge/i,
    }) as HTMLButtonElement;
    expect(show.disabled).toBe(false);
    expect(move.disabled).toBe(false);

    fireEvent.click(show);
    fireEvent.click(move);
    expect(onShowMain).toHaveBeenCalledTimes(1);
    expect(onMoveDisplay).toHaveBeenCalledTimes(1);

    // The main-bound actions stay dead.
    expect(stopButton().disabled).toBe(true);
    fireEvent.click(tab(/notes/i));
    expect(noteInput().disabled).toBe(true);
  });

  it("10. before the first snapshot there are no window controls either", () => {
    setup({ snapshot: null });
    expect(screen.queryByRole("button", { name: /show arvid/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /back to the screen edge/i }),
    ).toBeNull();
    expect(screen.queryAllByRole("tab").length).toBe(0);
  });

  it("11. opens on Transcript: the transcript is the body and the notes are not on this tab, but the quick note is", () => {
    setup({ snapshot: snap({ tail: [spoken], notes: [note("n1", "a note")] }) });
    expect(tab(/transcript/i).getAttribute("aria-selected")).toBe("true");
    expect(tab(/notes/i).getAttribute("aria-selected")).toBe("false");
    expect(screen.getByText("said aloud")).toBeTruthy();
    expect(screen.queryByText("a note")).toBeNull();
    expect(screen.getByLabelText("Quick note")).toBeTruthy();
  });

  it("11b. the quick note and ★ are under every tab, and a half-typed note survives a tab switch", () => {
    const { onNote } = setup();
    fireEvent.change(noteInput(), { target: { value: "half" } });
    for (const name of [/notes/i, /images/i, /transcript/i]) {
      fireEvent.click(tab(name));
      expect(noteInput().value).toBe("half");
      expect(screen.getByRole("button", { name: "Mark this moment" })).toBeTruthy();
    }
    fireEvent.keyDown(noteInput(), { key: "Enter" });
    expect(onNote).toHaveBeenCalledWith("half");
  });

  it("11c. ★ sends one note that says ★ Marked, through the same onNote, and leaves the typed note alone", () => {
    const { onNote } = setup();
    fireEvent.change(noteInput(), { target: { value: "typing" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark this moment" }));
    expect(onNote).toHaveBeenCalledTimes(1);
    expect(onNote).toHaveBeenCalledWith("★ Marked");
    expect(noteInput().value).toBe("typing");
  });

  it("11d. ★ is dead while main is out of reach, like the field", () => {
    setup({ stale: true });
    expect((screen.getByRole("button", { name: "Mark this moment" }) as HTMLButtonElement).disabled).toBe(true);
    expect(noteInput().disabled).toBe(true);
  });

  it("12. Notes swaps the body for the notes list — text and HH:MM stamps, newest last — and Transcript brings the transcript back", () => {
    setup({
      snapshot: snap({
        tail: [spoken],
        notes: [
          note("n1", "first note", new Date(2026, 8, 4, 9, 5)),
          note("n2", "second note", new Date(2026, 8, 4, 9, 47)),
        ],
      }),
    });

    fireEvent.click(tab(/notes/i));
    expect(tab(/notes/i).getAttribute("aria-selected")).toBe("true");
    expect(tab(/transcript/i).getAttribute("aria-selected")).toBe("false");
    expect(screen.queryByText("said aloud")).toBeNull();

    const first = screen.getByText("first note");
    const second = screen.getByText("second note");
    expect(
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("09:05")).toBeTruthy();
    expect(screen.getByText("09:47")).toBeTruthy();
    expect(screen.getByLabelText("Quick note")).toBeTruthy();

    fireEvent.click(tab(/transcript/i));
    expect(screen.getByText("said aloud")).toBeTruthy();
    expect(screen.queryByText("first note")).toBeNull();
  });

  it("13. the header — name, clock, Stop — persists across both tabs", () => {
    setup({ elapsedSeconds: 65 });
    expect(screen.getByText("Standup")).toBeTruthy();
    expect(screen.getByText("00:01:05")).toBeTruthy();
    expect(stopButton()).toBeTruthy();
    // MEE-229: the camera is a header control too, so it persists with them.
    expect(cameraButton()).toBeTruthy();

    fireEvent.click(tab(/notes/i));
    expect(screen.getByText("Standup")).toBeTruthy();
    expect(screen.getByText("00:01:05")).toBeTruthy();
    expect(stopButton()).toBeTruthy();
    expect(cameraButton()).toBeTruthy();
  });

  it("14. Notes shows an empty state when there are no notes yet", () => {
    setup();
    fireEvent.click(tab(/notes/i));
    expect(screen.getByText("Notes appear here.")).toBeTruthy();
  });

  it("15. tabs keep switching while stale; only the note input is dead", () => {
    setup({
      stale: true,
      snapshot: snap({ tail: [spoken], notes: [note("n1", "a note")] }),
    });
    fireEvent.click(tab(/notes/i));
    expect(screen.getByText("a note")).toBeTruthy();
    expect(noteInput().disabled).toBe(true);

    fireEvent.click(tab(/transcript/i));
    expect(screen.getByText("said aloud")).toBeTruthy();
  });

  it("16. Stop asks main to stop from either tab", () => {
    const { onStop } = setup();
    fireEvent.click(stopButton());
    expect(onStop).toHaveBeenCalledTimes(1);

    fireEvent.click(tab(/notes/i));
    fireEvent.click(stopButton());
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it("17. a half-typed note survives a round trip through Transcript", () => {
    const { onNote } = setup();
    fireEvent.click(tab(/notes/i));
    fireEvent.change(noteInput(), { target: { value: "draft" } });

    fireEvent.click(tab(/transcript/i));
    fireEvent.click(tab(/notes/i));
    expect(noteInput().value).toBe("draft");
    expect(onNote).not.toHaveBeenCalled();
  });

  // Windows: the panel window cannot take the keyboard until Rust activates
  // it, and a press on the field is the one signal that reaches the page first.
  it("23. a press on the quick-note field asks for the keyboard, once; a press on Stop does not", () => {
    const { onKeyboard } = setup();
    fireEvent.click(tab(/notes/i));
    fireEvent.pointerDown(noteInput());
    expect(onKeyboard).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(stopButton());
    expect(onKeyboard).toHaveBeenCalledTimes(1);
  });

  it("23b. stale: a press on the disabled quick-note field does not ask for the keyboard — pointer events reach a disabled field", () => {
    const { onKeyboard } = setup({ stale: true });
    fireEvent.click(tab(/notes/i));
    expect(noteInput().disabled).toBe(true);
    fireEvent.pointerDown(noteInput());
    expect(onKeyboard).not.toHaveBeenCalled();
  });
});

describe("PanelView — Images tab", () => {
  it("1. opens under the panel's id convention with a + that adds an image, and lists nothing yet", () => {
    setup();
    fireEvent.click(tab(/images/i));
    expect(tab(/images/i).getAttribute("aria-selected")).toBe("true");
    expect(tab(/images/i).id).toBe("panel-tabbtn-bilder");
    const panel = document.getElementById("panel-tab-bilder");
    expect(panel).not.toBeNull();
    expect(panel!.getAttribute("aria-labelledby")).toBe("panel-tabbtn-bilder");
    expect(addButton().disabled).toBe(false);
    expect(screen.getByText("Images appear here.")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("2. the picker hands the file's ORIGINAL bytes and mime over as source \"file\"; while main has not answered it says so, then the line clears", async () => {
    let release!: (o: VisualSendOutcome) => void;
    const onVisual = vi.fn(() => new Promise<VisualSendOutcome>((r) => { release = r; }));
    setup({ onVisual });
    fireEvent.click(tab(/images/i));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.getAttribute("accept")!.split(",").sort()).toEqual(["image/jpeg", "image/png"]);

    pick(png());
    await tick();
    expect(onVisual).toHaveBeenCalledTimes(1);
    const [bytes, mime, source] = onVisual.mock.calls[0] as unknown as [Uint8Array, string, string];
    expect(Array.from(bytes)).toEqual(PNG_BYTES);
    expect(mime).toBe("image/png");
    expect(source).toBe("file");
    expect(screen.getByText("Sending 4 B…")).toBeTruthy();

    await act(async () => { release("ok"); });
    expect(screen.queryByText("Sending 4 B…")).toBeNull();
    expect(screen.queryByText(/not added|not sent|did not confirm/i)).toBeNull();
  });

  it("3. ⌘V while the tab is open is taken as source \"paste\" and consumed; on another tab, or with no image, the paste is left alone", async () => {
    const { onVisual } = setup();
    fireEvent.click(tab(/images/i));
    const taken = paste([png()]);
    await tick();
    expect(taken.defaultPrevented).toBe(true);
    expect(onVisual).toHaveBeenCalledTimes(1);
    expect(onVisual.mock.calls[0][2]).toBe("paste");

    const text = paste([new File(["hello"], "a.txt", { type: "text/plain" })]);
    expect(text.defaultPrevented).toBe(false);

    fireEvent.click(tab(/notes/i));
    const elsewhere = paste([png()]);
    await tick();
    expect(elsewhere.defaultPrevented).toBe(false);
    expect(onVisual).toHaveBeenCalledTimes(1);
  });

  it("4. an image this slice does not take (a GIF) is told, not swallowed — paste and picker alike; a file that cannot be read is told too", async () => {
    const { onVisual } = setup();
    fireEvent.click(tab(/images/i));
    paste([gif()]);
    await tick();
    expect(onVisual).not.toHaveBeenCalled();
    expect(screen.getByText(/not a supported image/i)).toBeTruthy();

    pick(gif());
    await tick();
    expect(onVisual).not.toHaveBeenCalled();
    expect(screen.getByText(/not a supported image/i)).toBeTruthy();

    const gone = png();
    Object.defineProperty(gone, "arrayBuffer", { value: () => Promise.reject(new Error("ENOENT")) });
    paste([gone]);
    await tick();
    expect(onVisual).not.toHaveBeenCalled();
    expect(screen.getByText(/could not read/i)).toBeTruthy();
  });

  it("5. every send outcome is told with the size — refused, too large, refused by Rust, unconfirmed — and the next success clears it", async () => {
    const onVisual = vi.fn(async (): Promise<VisualSendOutcome> => "ok");
    setup({ onVisual });
    fireEvent.click(tab(/images/i));

    onVisual.mockResolvedValueOnce("refused");
    paste([png()]);
    await tick();
    expect(screen.getByText(/not added — the meeting is no longer running/i)).toBeTruthy();

    onVisual.mockResolvedValueOnce("tooLarge");
    paste([png()]);
    await tick();
    expect(screen.getByText(/4 B is over the panel's 67\.1 MB limit/)).toBeTruthy();

    onVisual.mockResolvedValueOnce("emitFailed");
    paste([png()]);
    await tick();
    expect(screen.getByText("Not sent — add the image again")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Capture refused/);

    onVisual.mockResolvedValueOnce("noAck");
    paste([png()]);
    await tick();
    expect(screen.getByText(/did not confirm the image \(4 B\)/)).toBeTruthy();

    paste([png()]);
    await tick();
    expect(screen.queryByText(/not added|not sent|did not confirm/i)).toBeNull();
  });

  it("6. lists what main has taken — HH:MM, file, and describing / the text / unavailable / failed — newest last", () => {
    setup({
      snapshot: snap({
        visuals: [
          visual("01", { status: "pending" }),
          visual("02", { file: "photo_02.jpg", status: "described", text: "A bench with a torque wrench." }),
          visual("03", { status: "failed", failure: "unavailable" }),
          visual("04", { status: "failed", failure: "failed", at: new Date(2026, 8, 8, 10, 47).toISOString() }),
        ],
      }),
    });
    fireEvent.click(tab(/images/i));
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0].textContent).toContain("10:31");
    expect(items[0].textContent).toContain("Photo 1");
    expect(items[0].textContent).toContain("Describing…");
    expect(items[1].textContent).toContain("Photo 2");
    expect(items[1].textContent).toContain("A bench with a torque wrench.");
    expect(items[2].textContent).toContain("No description — not available");
    expect(items[3].textContent).toContain("10:47");
    expect(items[3].textContent).toContain("No description — failed");
    expect(screen.queryByText("Images appear here.")).toBeNull();
  });

  it("7. the + is dead while stale, and whenever main says it takes no photo (imagesOpen false — the auto-end included); a paste then is left alone", async () => {
    const { onVisual } = setup({ stale: true });
    fireEvent.click(tab(/images/i));
    expect(addButton().disabled).toBe(true);
    const ev = paste([png()]);
    await tick();
    expect(ev.defaultPrevented).toBe(false);
    expect(onVisual).not.toHaveBeenCalled();
    cleanup();

    // Main's verdict is the gate, not the phase: an auto-end leaves the phase
    // `live` and imagesOpen false, and the + must follow imagesOpen.
    const closed = setup({ snapshot: snap({ phase: "live", imagesOpen: false }) });
    fireEvent.click(tab(/images/i));
    expect(addButton().disabled).toBe(true);
    const late = paste([png()]);
    await tick();
    expect(late.defaultPrevented).toBe(false);
    expect(closed.onVisual).not.toHaveBeenCalled();
    cleanup();

    setup({ snapshot: snap({ phase: "reconnecting", imagesOpen: true }) });
    fireEvent.click(tab(/images/i));
    expect(addButton().disabled).toBe(false);
  });

  it("8. a send in flight and its verdict survive a round trip through Transcript", async () => {
    let release!: (o: VisualSendOutcome) => void;
    const onVisual = vi.fn(() => new Promise<VisualSendOutcome>((r) => { release = r; }));
    setup({ onVisual });
    fireEvent.click(tab(/images/i));
    paste([png()]);
    await tick();
    expect(screen.getByText("Sending 4 B…")).toBeTruthy();

    fireEvent.click(tab(/transcript/i));
    expect(screen.queryByText("Sending 4 B…")).toBeNull();
    fireEvent.click(tab(/images/i));
    expect(screen.getByText("Sending 4 B…")).toBeTruthy();

    fireEvent.click(tab(/transcript/i));
    await act(async () => { release("noAck"); });
    fireEvent.click(tab(/images/i));
    expect(screen.queryByText("Sending 4 B…")).toBeNull();
    expect(screen.getByText(/did not confirm the image/)).toBeTruthy();
  });

  it("9. the header — name, clock, Stop — persists on Images too, and Stop still asks main", () => {
    const { onStop } = setup({ elapsedSeconds: 65 });
    fireEvent.click(tab(/images/i));
    expect(screen.getByText("Standup")).toBeTruthy();
    expect(screen.getByText("00:01:05")).toBeTruthy();
    fireEvent.click(stopButton());
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("10. the send seam rejecting — which sendVisual never does — still clears the in-flight line and says the image was not sent", async () => {
    const onVisual = vi.fn(async (): Promise<VisualSendOutcome> => { throw new Error("seam"); });
    setup({ onVisual });
    fireEvent.click(tab(/images/i));
    paste([png()]);
    await tick();
    await tick();
    expect(screen.queryByText("Sending 4 B…")).toBeNull();
    expect(screen.getByText("Not sent — add the image again")).toBeTruthy();
  });

  it("11. what is in flight and what went wrong share ONE live region", async () => {
    let release!: (o: VisualSendOutcome) => void;
    const onVisual = vi.fn()
      .mockResolvedValueOnce("noAck" as VisualSendOutcome)
      .mockImplementationOnce(() => new Promise<VisualSendOutcome>((r) => { release = r; }));
    setup({ onVisual });
    fireEvent.click(tab(/images/i));
    paste([png()]);
    await tick();
    expect(screen.getByText(/did not confirm the image/)).toBeTruthy();
    paste([png()]);
    await tick();
    const regions = screen.getAllByRole("status");
    expect(regions).toHaveLength(1);
    expect(regions[0].textContent).toContain("Sending 4 B…");
    expect(regions[0].textContent).toContain("did not confirm the image");
    await act(async () => { release("ok"); });
    expect(screen.queryByRole("status")).toBeNull();
  });

  // The camera button is a REQUEST, not a camera: acquiring one in the panel
  // webview permanently mutes the mic main holds, so it must reach main's own
  // handler and touch nothing on the photo path — wherever it is drawn. Since
  // MEE-229 it is drawn in the header, so the reach is tested from the tab the
  // panel actually opens on rather than from the one nobody found.
  it("12. the camera button is in the HEADER — on Transcript, the tab the panel opens on, without visiting Images — and asks main once, touching nothing on the photo path", () => {
    const { onCamera, onVisual } = setup();
    fireEvent.click(cameraButton());
    expect(onCamera).toHaveBeenCalledTimes(1);
    expect(onVisual).not.toHaveBeenCalled();
  });

  it("13. the camera button follows the + exactly: dead while stale, dead when main says it takes no photo (imagesOpen false, the auto-end), live again while reconnecting", () => {
    setup({ stale: true });
    expect(cameraButton().disabled).toBe(true);
    cleanup();

    setup({ snapshot: snap({ phase: "live", imagesOpen: false }) });
    expect(cameraButton().disabled).toBe(true);
    cleanup();

    setup({ snapshot: snap({ phase: "reconnecting", imagesOpen: true }) });
    expect(cameraButton().disabled).toBe(false);
  });

  it("14. exactly ONE camera button, in the header, on every tab — the Images tab has none of its own", () => {
    setup();
    for (const name of [/transcript/i, /notes/i, /images/i]) {
      fireEvent.click(tab(name));
      expect(screen.getAllByRole("button", { name: /take a photo/i })).toHaveLength(1);
    }
    // Ends on Images: the one button there is the header's, not the tab's own.
    expect(
      document.getElementById("panel-tab-bilder")!.contains(cameraButton()),
    ).toBe(false);
  });
});

describe("PanelView — recording notice", () => {
  const NOTICE = "Let everyone in the meeting know they are being recorded.";

  it.each(["live", "reconnecting", "interrupted"] as const)("shows the recording notice while %s", (phase) => {
    setup({ snapshot: snap({ phase }) });
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it.each(["idle", "starting", "finalizing", "ended"] as const)("shows no recording notice while %s", (phase) => {
    setup({ snapshot: snap({ phase }) });
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("keeps the recording notice when contact with main is lost", () => {
    setup({ snapshot: snap({ phase: "live" }), stale: true });
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it("lets the recording notice wrap instead of cutting it", () => {
    setup({ snapshot: snap({ phase: "live" }) });
    expect(screen.getByText(NOTICE).className).not.toMatch(/truncate/);
  });
});

describe("PanelView — who sees the meeting", () => {
  it("shows Team and Private only while main sends the running meeting's choice; a press asks main, and both are dead while stale", () => {
    const onTeam = vi.fn();
    setup({ onTeam });
    expect(screen.queryByRole("group", { name: "Who sees this meeting" })).toBeNull();
    cleanup();
    setup({ snapshot: snap({ team: "team" }), onTeam });
    expect(screen.getByRole("group", { name: "Who sees this meeting" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Team" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Private" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Private" }));
    expect(onTeam).toHaveBeenCalledWith("private");
    cleanup();
    setup({ snapshot: snap({ team: "team" }), onTeam, stale: true });
    expect((screen.getByRole("button", { name: "Private" }) as HTMLButtonElement).disabled, "main is out of reach").toBe(true);
    expect(onTeam).toHaveBeenCalledTimes(1);
  });
});
