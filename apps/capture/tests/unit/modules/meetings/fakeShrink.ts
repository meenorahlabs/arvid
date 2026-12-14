// Stand-ins for the two browser parts lib/shrink.ts asks its deps for (an image element and a canvas), for the
// meetings tests. Each records what is done to it in `steps`, in order, and the stand-ins keep a running sum of live
// pixels: width × height × 4 of an image from the moment its decode() is called until its src is removed, plus every
// canvas at the size the code gave it (a fresh canvas counts 0). `peak` is the most that sum ever reached. `how` says
// how the next image's decode and the next canvas behave; `sizes` gives the next images' natural sizes in order (the
// last one repeats); a held decode or encode waits in `held` until a test calls it. Made-up content only; nothing here
// decodes, draws or touches a disk. Not a test file (vitest's include is *.test.ts(x)); the tests import it.
import type { ShrinkDeps } from "@/modules/meetings/lib/shrink";

export const FOUR_K: [number, number] = [3840, 2160];
/** A 4K decode plus its 336 × 189 copy's canvas: the most one job may hold (33,431,616 bytes). */
export const ONE_4K_JOB = 3840 * 2160 * 4 + 336 * 189 * 4;

export type DecodeHow = "ok" | "reject" | "missing" | "hold";
export type EncodeHow = "ok" | "null" | "hold";

export interface FakeImage {
  /** Every value its src was set to, in order. */
  readonly srcs: string[];
  /** How often removeAttribute("src") was called. */
  readonly removed: number;
  readonly decodeCalls: number;
}
export interface FakeCanvas {
  readonly width: number;
  readonly height: number;
}

export function fakeShrink() {
  const w = {
    steps: [] as string[],
    live: 0,
    peak: 0,
    images: [] as FakeImage[],
    canvases: [] as FakeCanvas[],
    /** Every blob an encode answered with, in order. */
    small: [] as Blob[],
    held: [] as Array<() => void>,
    sizes: [FOUR_K] as Array<[number, number]>,
    how: { decode: "ok" as DecodeHow, context: true, draw: "ok" as "ok" | "throw", encode: "ok" as EncodeHow },
    deps: null as unknown as ShrinkDeps,
  };
  const add = (n: number) => {
    w.live += n;
    w.peak = Math.max(w.peak, w.live);
  };
  const context = (canvas: FakeCanvas) => ({
    set fillStyle(v: string) { w.steps.push(`fillStyle ${v}`); },
    get fillStyle() { return ""; },
    set imageSmoothingEnabled(v: boolean) { w.steps.push(`smoothing ${v}`); },
    get imageSmoothingEnabled() { return true; },
    set imageSmoothingQuality(v: string) { w.steps.push(`quality ${v}`); },
    get imageSmoothingQuality() { return "low"; },
    fillRect(...a: number[]) { w.steps.push(`fillRect ${a.join(",")} at ${canvas.width}x${canvas.height}`); },
    drawImage(img: unknown, ...a: number[]) {
      if (w.how.draw === "throw") throw new Error("draw failed: photo_07.png in /Users/ann/Documents");
      w.steps.push(`drawImage ${img === w.images.at(-1) ? "the image" : "another"} ${a.join(",")} at ${canvas.width}x${canvas.height}`);
    },
  });

  class Img {
    srcs: string[] = [];
    removed = 0;
    decodeCalls = 0;
    naturalWidth = 0;
    naturalHeight = 0;
    pixels = 0;
    current: string | null = null;
    declare decode?: () => Promise<void>;
    constructor(width: number, height: number, how: DecodeHow) {
      if (how === "missing") return;
      this.decode = () => {
        this.decodeCalls += 1;
        w.steps.push("decode");
        this.pixels = width * height * 4;
        add(this.pixels);
        const decoded = () => {
          this.naturalWidth = width;
          this.naturalHeight = height;
        };
        if (how === "reject") return Promise.reject(new Error("EncodingError: photo_07.png in /Users/ann/Documents"));
        if (how === "hold") return new Promise<void>((resolve) => { w.held.push(() => { decoded(); resolve(); }); });
        decoded();
        return Promise.resolve();
      };
    }
    get src() { return this.current ?? ""; }
    set src(v: string) {
      this.current = v;
      this.srcs.push(v);
      w.steps.push(`src ${v}`);
    }
    removeAttribute(name: string) {
      if (name !== "src") return;
      this.removed += 1;
      this.current = null;
      w.steps.push("src removed");
      add(-this.pixels);
      this.pixels = 0;
    }
  }

  class Canvas {
    private w0 = 0;
    private h0 = 0;
    get width() { return this.w0; }
    set width(v: number) { this.resize(v, this.h0); w.steps.push(`width ${v}`); }
    get height() { return this.h0; }
    set height(v: number) { this.resize(this.w0, v); w.steps.push(`height ${v}`); }
    private resize(nw: number, nh: number) {
      add((nw * nh - this.w0 * this.h0) * 4);
      this.w0 = nw;
      this.h0 = nh;
    }
    getContext(kind: string) {
      w.steps.push(`getContext ${kind}`);
      return w.how.context ? context(this) : null;
    }
    toBlob(cb: (b: Blob | null) => void, type?: string, quality?: number) {
      w.steps.push(`toBlob ${type} ${quality} at ${this.w0}x${this.h0}`);
      const how = w.how.encode;
      const blob = new Blob([new Uint8Array(7)], { type: type ?? "" });
      const answer = () => {
        if (how === "null") {
          cb(null);
          return;
        }
        w.small.push(blob);
        cb(blob);
      };
      if (how === "hold") w.held.push(answer);
      else void Promise.resolve().then(answer);
    }
  }

  w.deps = {
    image: () => {
      const [width, height] = w.sizes.length > 1 ? w.sizes.shift()! : w.sizes[0];
      const img = new Img(width, height, w.how.decode);
      w.images.push(img);
      w.steps.push("image made");
      return img as unknown as HTMLImageElement;
    },
    canvas: () => {
      const c = new Canvas();
      w.canvases.push(c);
      w.steps.push("canvas made");
      return c as unknown as HTMLCanvasElement;
    },
  };
  return w;
}
