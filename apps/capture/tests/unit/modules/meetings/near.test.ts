// @vitest-environment jsdom
// What "near the view" is for a picture (Ruling 11): a block within about one screen of the view is near (the observer
// edge NEAR_MARGIN, "100% 0px"), and it is far again only beyond about two screens (FAR_MARGIN, "200% 0px"), so a
// block between the two edges keeps what it has. observeNear tells a block's watcher true when the near edge reports
// the block inside it and false when the far edge reports it outside, nothing else; unwatching stops both edges and
// nothing is told after it; without an IntersectionObserver nothing is watched and nothing throws.
import { describe, expect, it } from "vitest";
import { FAR_MARGIN, NEAR_MARGIN, observeNear } from "@/modules/meetings/lib/near";

type Entry = { target: Element; isIntersecting: boolean };
class FakeObserver {
  static made: FakeObserver[] = [];
  observed: Element[] = [];
  unobserved: Element[] = [];
  disconnected = false;
  constructor(public cb: (entries: Entry[], o: FakeObserver) => void, public options?: { root?: Element | null; rootMargin?: string }) {
    FakeObserver.made.push(this);
  }
  observe(el: Element) { this.observed.push(el); }
  unobserve(el: Element) { this.unobserved.push(el); }
  disconnect() { this.disconnected = true; }
  takeRecords() { return []; }
}
const fresh = () => {
  FakeObserver.made = [];
  return () => FakeObserver as unknown as typeof IntersectionObserver;
};
const edge = (el: Element, margin: string) => FakeObserver.made.filter((o) => o.options?.rootMargin === margin && o.observed.includes(el));
const fire = (el: Element, margin: string, isIntersecting: boolean) => {
  for (const o of edge(el, margin)) o.cb([{ target: el, isIntersecting }], o);
};

describe("near the view", () => {
  it("the near edge is about one screen around the view and the far edge about two, with the view as root", () => {
    expect(NEAR_MARGIN).toBe("100% 0px");
    expect(FAR_MARGIN).toBe("200% 0px");
    const watch = observeNear(fresh());
    const el = document.createElement("div");
    watch(el, () => {});
    expect(edge(el, NEAR_MARGIN)).toHaveLength(1);
    expect(edge(el, FAR_MARGIN)).toHaveLength(1);
    expect(new Set(FakeObserver.made.map((o) => o.options?.rootMargin))).toEqual(new Set([NEAR_MARGIN, FAR_MARGIN]));
    for (const o of FakeObserver.made) expect(o.options?.root ?? null).toBeNull();
  });

  it("tells true when the block comes inside the near edge, false when it leaves the far edge, and nothing else", () => {
    const watch = observeNear(fresh());
    const el = document.createElement("div");
    const told: boolean[] = [];
    watch(el, (near) => told.push(near));
    fire(el, FAR_MARGIN, true);
    fire(el, NEAR_MARGIN, false);
    expect(told).toEqual([]);
    fire(el, NEAR_MARGIN, true);
    expect(told).toEqual([true]);
    fire(el, NEAR_MARGIN, false);
    expect(told).toEqual([true]);
    fire(el, FAR_MARGIN, false);
    expect(told).toEqual([true, false]);
  });

  it("unwatching stops both edges, and nothing is told after it", () => {
    const watch = observeNear(fresh());
    const el = document.createElement("div");
    const told: boolean[] = [];
    const stop = watch(el, (near) => told.push(near));
    const edges = [...edge(el, NEAR_MARGIN), ...edge(el, FAR_MARGIN)];
    stop();
    for (const o of edges) expect(o.disconnected || o.unobserved.includes(el)).toBe(true);
    fire(el, NEAR_MARGIN, true);
    fire(el, FAR_MARGIN, false);
    expect(told).toEqual([]);
  });

  it("without an IntersectionObserver nothing is watched and nothing throws", () => {
    const watch = observeNear(() => undefined);
    const told: boolean[] = [];
    const stop = watch(document.createElement("div"), (near) => told.push(near));
    expect(() => stop()).not.toThrow();
    expect(told).toEqual([]);
  });
});
