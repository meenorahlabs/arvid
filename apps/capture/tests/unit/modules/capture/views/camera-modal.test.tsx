/* @vitest-environment jsdom */
// The viewfinder sheet (MEE-226 step 5) — pure display over useCamera's value,
// the recap/countdown dialog shape. Every phase renders EXACTLY its own
// buttons and every button calls EXACTLY its own action: Keep commits a photo
// irreversibly (photo_NN.jpg, an append-only visual.txt line, a meeting.json
// record, a paid describe, a sync) and Retake throws the frame away, so the
// two are asserted in both directions — a swap must turn two tests red.
//
// The sheet is the ACTIVITY's (CaptureSession renders it beside the recap);
// nothing here knows that, which is why app-camera.test.tsx exists.
//
// The keyboard (Space = the phase's primary action, R = Retake) and the hold
// after a Keep have their own blocks. The last block pins the 2026-09-18
// layout rule (one set of rows in every open phase, so Take / Retake cannot
// move the buttons). jsdom lays nothing out, so there the class list IS the
// assertion.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderInShell } from "../../../../helpers/renderInShell";
import { CameraModal } from "@/modules/capture/views/camera-modal";
import type { CameraValue } from "@/modules/capture/hooks/useCamera";

afterEach(() => cleanup());

const dev = (deviceId: string, label: string): MediaDeviceInfo =>
  ({ deviceId, kind: "videoinput", label, groupId: "g", toJSON: () => ({}) }) as MediaDeviceInfo;

function fakeCamera(over: Partial<CameraValue> = {}): CameraValue {
  return {
    state: { phase: "closed" },
    videoRef: vi.fn(),
    frozenUrl: null,
    devices: [],
    deviceId: null,
    notice: null,
    open: vi.fn(),
    shutter: vi.fn(),
    keep: vi.fn(),
    retake: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    pickDevice: vi.fn(),
    ...over,
  };
}

const button = (name: string) => screen.queryByRole("button", { name });
const BUTTONS = ["Take", "Keep", "Retake", "Try again", "Done"] as const;
/** Assert the dialog shows these buttons and NONE of the others. */
function onlyButtons(...want: string[]): void {
  for (const name of BUTTONS) {
    const found = button(name) !== null;
    expect(found, `${name} should ${want.includes(name) ? "" : "not "}be on screen`).toBe(want.includes(name));
  }
}
const video = () => document.querySelector("video");

describe("CameraModal — what each phase shows", () => {
  it("closed renders nothing at all — no dialog to trap a click", () => {
    const { container } = renderInShell(<CameraModal camera={fakeCamera()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("opening: the starting line and Done — nothing that could commit a frame", () => {
    renderInShell(<CameraModal camera={fakeCamera({ state: { phase: "opening" } })} />);
    expect(screen.getByRole("dialog", { name: "Camera" })).toBeTruthy();
    expect(screen.getByText("starting the camera…")).toBeTruthy();
    onlyButtons("Done");
  });

  it("aiming: the live video, the device picker with the Continuity line, Take and Done", () => {
    renderInShell(<CameraModal camera={fakeCamera({ state: { phase: "aiming" } })} />);
    expect(video()).toBeTruthy();
    expect(video()!.hasAttribute("hidden")).toBe(false);
    expect(screen.getByRole("combobox", { name: "Which camera" })).toBeTruthy();
    expect(screen.getByText(/Continuity Camera/)).toBeTruthy();
    onlyButtons("Take", "Done");
  });

  it("frozen: the grabbed JPEG over a still-MOUNTED video, and Retake / Keep / Done", () => {
    renderInShell(<CameraModal camera={fakeCamera({ state: { phase: "frozen" }, frozenUrl: "blob:frozen" })} />);
    const img = screen.getByRole("presentation") as HTMLImageElement;
    expect(img.tagName).toBe("IMG");
    expect(img.getAttribute("src")).toBe("blob:frozen");
    // The stream stays attached UNDER the frozen frame, which is what makes
    // Retake instant — so the element must still be there, and (2026-09-18)
    // not hidden either: the JPEG is laid over it, so the box keeps its height.
    expect(video()).toBeTruthy();
    expect(video()!.hasAttribute("hidden")).toBe(false);
    onlyButtons("Retake", "Keep", "Done");
  });

  it.each([
    ["denied", "camera access is off — System Settings → Privacy & Security → Camera"],
    ["notFound", "no camera found"],
    ["busy", "the camera could not be started — is another app using it?"],
    ["gone", "the camera went away — is the phone locked and still?"],
    ["unknown", "the camera could not be started"],
  ] as const)("failed(%s) names what went wrong and offers Try again / Done", (failure, copy) => {
    renderInShell(<CameraModal camera={fakeCamera({ state: { phase: "failed", failure } })} />);
    expect(screen.getByText(copy)).toBeTruthy();
    expect(video()!.hasAttribute("hidden")).toBe(true);
    onlyButtons("Try again", "Done");
  });

  it.each([
    ["defaultCamera", "using the default camera"],
    ["grabFailed", "could not capture the frame"],
    ["refused", "not added — the meeting is no longer running"],
  ] as const)("the %s notice is announced", (notice, copy) => {
    renderInShell(<CameraModal camera={fakeCamera({ state: { phase: "aiming" }, notice })} />);
    expect(screen.getByRole("status").textContent).toBe(copy);
  });
});

describe("CameraModal — what each button does", () => {
  it("Take asks for the frame and commits nothing", () => {
    const camera = fakeCamera({ state: { phase: "aiming" } });
    renderInShell(<CameraModal camera={camera} />);
    fireEvent.click(button("Take")!);
    expect(camera.shutter).toHaveBeenCalledTimes(1);
    expect(camera.keep).not.toHaveBeenCalled();
    expect(camera.cancel).not.toHaveBeenCalled();
  });

  it("Keep commits the frozen frame — and NOT retake", () => {
    const camera = fakeCamera({ state: { phase: "frozen" }, frozenUrl: "blob:frozen" });
    renderInShell(<CameraModal camera={camera} />);
    fireEvent.click(button("Keep")!);
    expect(camera.keep).toHaveBeenCalledTimes(1);
    expect(camera.retake).not.toHaveBeenCalled();
    expect(camera.cancel).not.toHaveBeenCalled();
  });

  it("Retake throws the frame away — and NOT keep", () => {
    const camera = fakeCamera({ state: { phase: "frozen" }, frozenUrl: "blob:frozen" });
    renderInShell(<CameraModal camera={camera} />);
    fireEvent.click(button("Retake")!);
    expect(camera.retake).toHaveBeenCalledTimes(1);
    expect(camera.keep).not.toHaveBeenCalled();
    expect(camera.cancel).not.toHaveBeenCalled();
  });

  it("Done cancels, from a phase that also offers Keep", () => {
    const camera = fakeCamera({ state: { phase: "frozen" }, frozenUrl: "blob:frozen" });
    renderInShell(<CameraModal camera={camera} />);
    fireEvent.click(button("Done")!);
    expect(camera.cancel).toHaveBeenCalledTimes(1);
    expect(camera.keep).not.toHaveBeenCalled();
    expect(camera.retake).not.toHaveBeenCalled();
  });

  it("Try again retries — it does not cancel", () => {
    const camera = fakeCamera({ state: { phase: "failed", failure: "busy" } });
    renderInShell(<CameraModal camera={camera} />);
    fireEvent.click(button("Try again")!);
    expect(camera.retry).toHaveBeenCalledTimes(1);
    expect(camera.cancel).not.toHaveBeenCalled();
  });

  it("the picker lists the cameras by label and reports the chosen id; the default option picks nothing", () => {
    const camera = fakeCamera({
      state: { phase: "aiming" },
      devices: [dev("a", "MacBook Pro Camera"), dev("b", "")],
      deviceId: "a",
    });
    renderInShell(<CameraModal camera={camera} />);
    const select = screen.getByRole("combobox", { name: "Which camera" }) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => [o.value, o.textContent])).toEqual([
      ["", "Default camera"],
      ["a", "MacBook Pro Camera"],
      ["b", "b"],   // a camera with no label yet is still addressable
    ]);
    expect(select.value).toBe("a");

    fireEvent.change(select, { target: { value: "b" } });
    expect(camera.pickDevice).toHaveBeenCalledTimes(1);
    expect(camera.pickDevice).toHaveBeenCalledWith("b");

    // "Default camera" is the platform's choice, not a device: nothing to pick.
    fireEvent.change(select, { target: { value: "" } });
    expect(camera.pickDevice).toHaveBeenCalledTimes(1);
  });
});

describe("CameraModal — the key on each button", () => {
  /** The shortcut label inside a button: aria-hidden, so not part of its name. */
  const key = (name: string) => button(name)!.querySelector("kbd");
  const frozenCam = () => fakeCamera({ state: { phase: "frozen" }, frozenUrl: "blob:frozen" });

  it.each([
    ["Take", "space", "Space"],
    ["Done", "esc", "Escape"],
  ] as const)("aiming: %s shows %s and announces %s", (name, label, shortcut) => {
    renderInShell(<CameraModal camera={fakeCamera({ state: { phase: "aiming" } })} />);
    expect(key(name)!.textContent).toBe(label);
    expect(key(name)!.getAttribute("aria-hidden")).toBe("true");
    expect(button(name)!.getAttribute("aria-keyshortcuts")).toBe(shortcut);
  });

  it.each([
    ["Keep", "space", "Space"],
    ["Retake", "R", "R"],
    ["Done", "esc", "Escape"],
  ] as const)("frozen: %s shows %s and announces %s", (name, label, shortcut) => {
    renderInShell(<CameraModal camera={frozenCam()} />);
    expect(key(name)!.textContent).toBe(label);
    expect(key(name)!.getAttribute("aria-hidden")).toBe("true");
    expect(button(name)!.getAttribute("aria-keyshortcuts")).toBe(shortcut);
  });

  it("the label stays out of the accessible name", () => {
    renderInShell(<CameraModal camera={frozenCam()} />);
    for (const name of ["Retake", "Keep", "Done"]) expect(button(name)!.textContent).toBe(name + key(name)!.textContent);
    expect(screen.getByRole("button", { name: "Keep" })).toBeTruthy();   // exact name, not "Keep space"
  });

  it("Try again has no key and no shortcut", () => {
    renderInShell(<CameraModal camera={fakeCamera({ state: { phase: "failed", failure: "busy" } })} />);
    expect(key("Try again")).toBeNull();
    expect(button("Try again")!.hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it("while Take is held (Describing…) its label stays, greyed with the disabled button", () => {
    renderInShell(<CameraModal camera={fakeCamera({ state: { phase: "aiming", waitingFor: "p1" } })} />);
    const take = screen.getByRole("button", { name: "Describing…" }) as HTMLButtonElement;
    expect(take.disabled).toBe(true);
    expect(take.querySelector("kbd")!.textContent).toBe("space");
    expect(take.className).toContain("disabled:opacity-50");
  });
});

describe("CameraModal — the ways out", () => {
  it("Escape cancels the shot, once", () => {
    const camera = fakeCamera({ state: { phase: "aiming" } });
    renderInShell(<CameraModal camera={camera} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(camera.cancel).toHaveBeenCalledTimes(1);
  });

  it("Escape closes from the frozen phase and while held, even with focus in the picker", () => {
    const frozen = fakeCamera({ state: { phase: "frozen" }, frozenUrl: "blob:frozen" });
    renderInShell(<CameraModal camera={frozen} />);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(frozen.cancel).toHaveBeenCalledTimes(1);
    expect(frozen.keep).not.toHaveBeenCalled();
  });

  it("a click on the backdrop does NOT cancel — a mis-click must never discard an aimed shot", () => {
    const camera = fakeCamera({ state: { phase: "frozen" }, frozenUrl: "blob:frozen" });
    renderInShell(<CameraModal camera={camera} />);
    fireEvent.click(screen.getByRole("dialog").parentElement!);
    expect(camera.cancel).not.toHaveBeenCalled();
  });
});

describe("CameraModal — the keyboard", () => {
  const space = (target: EventTarget = window, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(target, { key: " ", ...init });
  const frozenCam = () => fakeCamera({ state: { phase: "frozen" }, frozenUrl: "blob:frozen" });

  it("Space takes while aiming, once, and prevents the browser's own click on a focused button", () => {
    const camera = fakeCamera({ state: { phase: "aiming" } });
    renderInShell(<CameraModal camera={camera} />);
    const notPrevented = space();
    expect(camera.shutter).toHaveBeenCalledTimes(1);
    expect(camera.keep).not.toHaveBeenCalled();
    expect(notPrevented).toBe(false);   // fireEvent returns false when preventDefault ran
  });

  it("Space keeps while frozen — and only Keep: no retake, no cancel, the sheet is the hook's to leave open", () => {
    const camera = frozenCam();
    renderInShell(<CameraModal camera={camera} />);
    space();
    expect(camera.keep).toHaveBeenCalledTimes(1);
    expect(camera.shutter).not.toHaveBeenCalled();
    expect(camera.retake).not.toHaveBeenCalled();
    expect(camera.cancel).not.toHaveBeenCalled();
  });

  it("R retakes while frozen, in either case, and does nothing while aiming", () => {
    const camera = frozenCam();
    const { unmount } = renderInShell(<CameraModal camera={camera} />);
    fireEvent.keyDown(window, { key: "r" });
    fireEvent.keyDown(window, { key: "R" });
    expect(camera.retake).toHaveBeenCalledTimes(2);
    expect(camera.keep).not.toHaveBeenCalled();
    unmount();
    const aiming = fakeCamera({ state: { phase: "aiming" } });
    renderInShell(<CameraModal camera={aiming} />);
    fireEvent.keyDown(window, { key: "r" });
    expect(aiming.retake).not.toHaveBeenCalled();
  });

  it("a modified R (⌘R) is the browser's, not Retake", () => {
    const camera = frozenCam();
    renderInShell(<CameraModal camera={camera} />);
    fireEvent.keyDown(window, { key: "r", metaKey: true });
    expect(camera.retake).not.toHaveBeenCalled();
  });

  it("keys typed in the camera picker are the picker's: Space and R do nothing there", () => {
    const camera = fakeCamera({ state: { phase: "aiming" } });
    const { unmount } = renderInShell(<CameraModal camera={camera} />);
    space(screen.getByRole("combobox"));
    expect(camera.shutter).not.toHaveBeenCalled();
    unmount();
    const frozen = frozenCam();
    renderInShell(<CameraModal camera={frozen} />);
    space(screen.getByRole("combobox"));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "r" });
    expect(frozen.keep).not.toHaveBeenCalled();
    expect(frozen.retake).not.toHaveBeenCalled();
  });

  it("a held key (repeat) fires once — Space and R", () => {
    const camera = fakeCamera({ state: { phase: "aiming" } });
    const { unmount } = renderInShell(<CameraModal camera={camera} />);
    space(window);
    space(window, { repeat: true });
    space(window, { repeat: true });
    expect(camera.shutter).toHaveBeenCalledTimes(1);
    unmount();
    const frozen = frozenCam();
    renderInShell(<CameraModal camera={frozen} />);
    space(window, { repeat: true });
    fireEvent.keyDown(window, { key: "r", repeat: true });
    expect(frozen.keep).not.toHaveBeenCalled();
    expect(frozen.retake).not.toHaveBeenCalled();
  });

  it("opening and failed: Space and R do nothing", () => {
    const opening = fakeCamera({ state: { phase: "opening" } });
    const { unmount } = renderInShell(<CameraModal camera={opening} />);
    space();
    unmount();
    const failed = fakeCamera({ state: { phase: "failed", failure: "busy" } });
    renderInShell(<CameraModal camera={failed} />);
    space();
    fireEvent.keyDown(window, { key: "r" });
    for (const c of [opening, failed]) {
      expect(c.shutter).not.toHaveBeenCalled();
      expect(c.keep).not.toHaveBeenCalled();
      expect(c.retake).not.toHaveBeenCalled();
    }
  });

  it("opening the sheet takes the focus out of a field main had focused, so Space reaches the sheet", () => {
    const note = document.createElement("textarea");
    document.body.appendChild(note);
    note.focus();
    const camera = fakeCamera({ state: { phase: "aiming" } });
    renderInShell(<CameraModal camera={camera} />);
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    fireEvent.keyDown(document.activeElement!, { key: " " });
    expect(camera.shutter).toHaveBeenCalledTimes(1);
    note.remove();
  });

  it("Space's keyup is swallowed while the sheet is open (WebKit clicks a focused button on keyup) — but not in the picker", () => {
    renderInShell(<CameraModal camera={fakeCamera({ state: { phase: "aiming" } })} />);
    expect(fireEvent.keyUp(window, { key: " " })).toBe(false);
    expect(fireEvent.keyUp(screen.getByRole("combobox"), { key: " " })).toBe(true);
  });

  it("the listener goes with the sheet: closed, and after unmount, no key reaches the hook", () => {
    const closed = fakeCamera();
    renderInShell(<CameraModal camera={closed} />);
    space();
    expect(closed.shutter).not.toHaveBeenCalled();
    const camera = fakeCamera({ state: { phase: "aiming" } });
    renderInShell(<CameraModal camera={camera} />).unmount();
    space();
    expect(camera.shutter).not.toHaveBeenCalled();
  });
});

describe("CameraModal — the hold after a Keep", () => {
  const held = () => fakeCamera({ state: { phase: "aiming", waitingFor: "p1" } });

  it("the shutter reads Describing… and is disabled; Done stays", () => {
    renderInShell(<CameraModal camera={held()} />);
    const take = screen.getByRole("button", { name: "Describing…" }) as HTMLButtonElement;
    expect(take.disabled).toBe(true);
    expect(button("Take")).toBeNull();
    expect((button("Done") as HTMLButtonElement).disabled).toBe(false);
  });

  it("Space does nothing during the hold (and is still swallowed)", () => {
    const camera = held();
    renderInShell(<CameraModal camera={camera} />);
    expect(fireEvent.keyDown(window, { key: " " })).toBe(false);
    expect(camera.shutter).not.toHaveBeenCalled();
    expect(camera.keep).not.toHaveBeenCalled();
  });

  it("the picker is disabled while held, and a change event picks nothing — a pick would reopen the shot and drop the hold", () => {
    const camera = fakeCamera({ state: { phase: "aiming", waitingFor: "p1" }, devices: [dev("a", "A"), dev("b", "B")] });
    renderInShell(<CameraModal camera={camera} />);
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    fireEvent.change(select, { target: { value: "b" } });
    expect(camera.pickDevice).not.toHaveBeenCalled();
  });

  it("the Take button comes back, and Space works again, when the hold ends", () => {
    const camera = held();
    const { rerender } = renderInShell(<CameraModal camera={camera} />);
    rerender(<CameraModal camera={{ ...camera, state: { phase: "aiming" } }} />);
    expect((button("Take") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Describing…" })).toBeNull();
    fireEvent.keyDown(window, { key: " " });
    expect(camera.shutter).toHaveBeenCalledTimes(1);
  });
});

// 2026-09-18: "the menu moved around each time" on Take / Retake. The sheet is
// centred, so any row that exists in one phase and not another moves the
// buttons. Each case below goes red if one part of the fix is reverted: the
// picker rendered only while aiming, the JPEG replacing the video (hidden)
// instead of overlaying it, the notice line rendered only when there is one,
// the starting / failure line as a row of its own.
describe("CameraModal — one layout for every open phase", () => {
  const OPEN = ["opening", "aiming", "frozen", "failed"] as const;
  /** A camera value in that phase, with what the phase needs (a JPEG when frozen). */
  const at = (phase: (typeof OPEN)[number], over: Partial<CameraValue> = {}): CameraValue =>
    fakeCamera({
      state: phase === "failed" ? { phase, failure: "busy" } : { phase },
      ...(phase === "frozen" ? { frozenUrl: "blob:frozen" } : {}),
      ...over,
    });
  const picker = () => screen.getByRole("combobox", { name: "Which camera" }) as HTMLSelectElement;
  /** The media box — the video's parent, whatever else is in it. */
  const box = () => video()!.parentElement!;

  it("the dialog has the same rows in all four phases — nothing comes or goes", () => {
    const rows = (phase: (typeof OPEN)[number]) => {
      const { unmount } = renderInShell(<CameraModal camera={at(phase)} />);
      const list = Array.from(screen.getByRole("dialog").children).map((c) => c.className);
      unmount();
      return list;
    };
    const [first, ...rest] = OPEN.map(rows);
    expect(first).toHaveLength(4);   // title, media box, picker block, buttons
    for (const other of rest) expect(other).toEqual(first);
  });

  it.each(OPEN)("%s: the picker and its Continuity line are on screen — enabled only while aiming", (phase) => {
    renderInShell(<CameraModal camera={at(phase)} />);
    expect(picker().disabled).toBe(phase !== "aiming");
    expect(screen.getByText(/Continuity Camera/)).toBeTruthy();
  });

  it("a change on the frozen picker picks nothing — a pick reopens the shot, which would throw the frame away", () => {
    const camera = at("frozen", { devices: [dev("a", "A"), dev("b", "B")], deviceId: "a" });
    renderInShell(<CameraModal camera={camera} />);
    fireEvent.change(picker(), { target: { value: "b" } });
    expect(camera.pickDevice).not.toHaveBeenCalled();
  });

  it("frozen lays the JPEG OVER the video — neither hidden, the same fit in the same box; aiming has no JPEG", () => {
    const { unmount } = renderInShell(<CameraModal camera={at("frozen")} />);
    const img = screen.getByRole("presentation") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("blob:frozen");
    expect(img.hasAttribute("hidden")).toBe(false);
    expect(video()!.hasAttribute("hidden")).toBe(false);
    expect(img.parentElement).toBe(box());
    expect(img.className).toBe(video()!.className);   // same fit ⇒ the frame lands exactly on the picture
    // Named, not only equal: WebKit's defaults differ (<video> contain, <img>
    // fill), so two bare class lists would be equal AND stretch the JPEG.
    expect(img.className).toMatch(/\bobject-contain\b/);
    expect(img.className).toMatch(/\babsolute\b/);     // over it, not after it in flow
    unmount();
    renderInShell(<CameraModal camera={at("aiming")} />);
    expect(screen.queryByRole("presentation")).toBeNull();
  });

  it.each(OPEN)("%s: the media box is a fixed 16:9 that positions its overlays — its height owes nothing to what is showing", (phase) => {
    renderInShell(<CameraModal camera={at(phase)} />);
    expect(box().className).toMatch(/\baspect-video\b/);
    expect(box().className).toMatch(/\brelative\b/);
  });

  it("the notice line is there, one line tall, with or without a notice", () => {
    const { unmount } = renderInShell(<CameraModal camera={at("aiming")} />);
    const empty = screen.getByRole("status");
    expect(empty.textContent).toBe("");
    expect(empty.className).toContain("min-h-[1lh]");
    const cls = empty.className;
    unmount();
    renderInShell(<CameraModal camera={at("frozen", { notice: "refused" })} />);
    const full = screen.getByRole("status");
    expect(full.textContent).toBe("not added — the meeting is no longer running");
    expect(full.className).toBe(cls);
  });

  it.each([
    ["opening", "starting the camera…"],
    ["failed", "the camera could not be started — is another app using it?"],
  ] as const)("%s: its line is laid over the media box, not a row of its own", (phase, copy) => {
    renderInShell(<CameraModal camera={at(phase)} />);
    const line = screen.getByText(copy);
    expect(line.parentElement).toBe(box());
    expect(line.className).toMatch(/\babsolute\b/);
  });
});
