// @vitest-environment jsdom
// More about photos on the Add page: one still on its way is not taken twice, photos on their way are let go at Discard,
// Add waits for them and the price counts them, every address is released once nothing can bring its photo back, and a
// photo that can't be opened or is on its way is told on the empty page too.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { REC, button, choose, file, mountAddPage, page, playable, press, settle, type Facts } from "../../../../helpers/addPage";

beforeEach(() => { playable(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** A photo whose time is not read until `open()`: it stays on its way. */
function slow() {
  let open: () => void = () => {};
  const gate = new Promise<null>((resolve) => { open = () => resolve(null); });
  return { facts: { "slow.heic": { taken: gate as never } }, open: async () => { open(); await settle(); } };
}
const shown = () => screen.queryAllByRole("button", { name: /^Show .* large$/ }).length;
const pulsing = () => document.querySelectorAll(".animate-pulse").length;

describe("photos on their way", () => {
  it("the same file still on its way is one photo", async () => {
    const s = slow();
    mountAddPage({ facts: s.facts });
    await choose([file(REC), file("slow.heic")]);
    await choose([file("slow.heic")], "photos");
    await s.open();
    expect(shown()).toBe(1);
  });

  it("the same file twice in one drop is one photo", async () => {
    mountAddPage();
    await choose([file(REC), file("a.heic"), file("a.heic")]);
    expect(shown()).toBe(1);
  });

  it("are let go at Discard and do not land in the next draft", async () => {
    const s = slow();
    mountAddPage({ facts: s.facts });
    await choose([file(REC), file("slow.heic")]);
    await press("Discard");
    await s.open();
    await choose([file(REC)]);
    expect(shown()).toBe(0);
    expect(page()).not.toContain("1 photo at 10");
  });

  it("are let go when a drop is still being sorted at Discard", async () => {
    mountAddPage();
    await choose([file(REC)]);
    await act(async () => {
      fireEvent.change(document.querySelector('input[data-pick="photos"]')!, { target: { files: [file("a.heic")] } });
      fireEvent.click(button("Discard"));
    });
    await settle();
    await choose([file(REC)]);
    expect(shown()).toBe(0);
    expect(button("Add").disabled).toBe(false);
  });

  it("Add and its key wait for them, and the price counts them", async () => {
    const s = slow();
    const { added } = mountAddPage({ facts: s.facts });
    await choose([file(REC), file("slow.heic")]);
    expect(button("Add").disabled).toBe(true);
    expect(page()).toContain("About 346 credits");
    expect(pulsing()).toBe(1);
    fireEvent.keyDown(document, { key: "Enter", metaKey: true });
    fireEvent.keyDown(document, { key: "Enter", ctrlKey: true });
    await settle();
    expect(added.inputs).toEqual([]);
    await s.open();
    expect(button("Add").disabled).toBe(false);
    expect(page()).toContain("About 346 credits");
    await press("Add");
    expect(added.inputs).toHaveLength(1);
  });

  it("the price counts at most the 200 photos the platform describes", async () => {
    mountAddPage();
    await choose([file(REC), ...Array.from({ length: 201 }, (_, i) => file(`p${i}.heic`))]);
    expect(page()).toContain("About 2,336 credits");
    expect(page()).toContain("48 min at 7 credits, 200 photos at 10");
  });
});

describe("the pictures' addresses", () => {
  it("are all released after Add", async () => {
    const { released } = mountAddPage();
    await choose([file(REC), file("a.heic"), file("b.heic")]);
    expect(released).toEqual([]);
    await press("Add");
    expect([...released].sort()).toEqual(["blob:1", "blob:2", "blob:3"]);
  });

  it("are released after Discard only once Undo is no longer possible", async () => {
    const { released } = mountAddPage();
    await choose([file(REC), file("a.heic"), file("b.heic")]);
    await press("Discard");
    expect(released).toEqual([]);
    await press("Undo");
    await press("Discard");
    expect(released).toEqual([]);
    await press("Close");
    expect([...released].sort()).toEqual(["blob:1", "blob:2", "blob:3"]);
  });

  it("a photo removed before Discard keeps its address until Discard can no longer be undone", async () => {
    const { released } = mountAddPage();
    await choose([file(REC), file("a.heic"), file("b.heic")]);
    await press("Remove a.heic");
    await press("Discard");
    expect(released).toEqual([]);
    await press("Close");
    expect([...released].sort()).toEqual(["blob:1", "blob:2", "blob:3"]);
  });

  it("a removed photo's address is released when the next photo change ends Undo", async () => {
    const { released } = mountAddPage();
    await choose([file(REC), file("a.heic"), file("b.heic")]);
    await press("Remove a.heic");
    expect(released).toEqual([]);
    await press("Remove b.heic");
    expect(released).toEqual(["blob:2"]);
  });
});

describe("on the empty page", () => {
  it("a photo that can't be opened is named, in the drop area", async () => {
    mountAddPage({ facts: { "bad.heic": { opens: false } } });
    await choose([file("bad.heic")]);
    expect(screen.getAllByRole("status").map((e) => e.textContent)).toContain("bad.heic could not be opened. Save it as JPEG and add it again.");
    await choose([file("a.heic")]);
    expect(page()).toContain("1 photo is ready");
    expect(page()).not.toContain("could not be opened");
  });

  it("photos on their way show as empty places among the small pictures", async () => {
    const s = slow();
    mountAddPage({ facts: s.facts });
    await choose([file("a.heic"), file("slow.heic")]);
    expect(pulsing()).toBe(1);
    await s.open();
    expect(pulsing()).toBe(0);
    expect(page()).toContain("2 photos are ready");
  });
});

describe("the pictures' addresses while React schedules on its own", () => {
  const real = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean });
  const before = real.IS_REACT_ACT_ENVIRONMENT;
  afterEach(() => { real.IS_REACT_ACT_ENVIRONMENT = before; });
  const wait = async (ms = 30) => { await new Promise((r) => setTimeout(r, ms)); };
  const inUse = () => [...document.querySelectorAll("img, audio")].map((e) => e.getAttribute("src")).filter((u): u is string => !!u);
  /**
   * A choose without act: the change goes to React as a browser would send it. It waits at least 30 rounds, so a
   * release that comes too early has time to show, and then for the pictures and players themselves (up to 300
   * rounds), not for a time.
   */
  const give = async (files: File[], pick: "all" | "photos" = "all") => {
    const input = document.querySelector(`input[data-pick="${pick}"]`) as HTMLInputElement;
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    for (let i = 0; i < 300 && (i < 30 || inUse().length < files.length); i += 1) await wait(10);
  };

  it("none is released while a picture or the player uses it, and all are released once after Add", async () => {
    // Each photo's time arrives on a timer of its own, so React renders and runs its effects between two photos.
    const facts: Record<string, Facts> = {};
    for (let i = 0; i < 30; i += 1) facts[`p${i}.heic`] = { get taken() { return new Promise<null>((r) => setTimeout(() => r(null), 1)) as never; } };
    const { released } = mountAddPage({ facts });
    real.IS_REACT_ACT_ENVIRONMENT = false;
    await give([file(REC), ...Array.from({ length: 30 }, (_, i) => file(`p${i}.heic`))]);
    expect(inUse()).toHaveLength(31);
    expect(released.filter((u) => inUse().includes(u))).toEqual([]);
    expect(released).toEqual([]);
    real.IS_REACT_ACT_ENVIRONMENT = true;
    await press("Add");
    expect([...released].sort()).toEqual(Array.from({ length: 31 }, (_, i) => `blob:${i + 1}`).sort());
    expect(new Set(released).size).toBe(released.length);
  });
});
