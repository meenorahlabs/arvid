// A meeting picture's preview, made in the window: a small JPEG copy that fits inside 336 × 224, or the original when
// it already fits or a copy cannot be made. Nothing here logs, reads a disk or talks to Tauri; the two browser parts it
// needs (an image element and a canvas) come in through `ShrinkDeps`.
//
// Everything a job makes (the image's src, the decode URL, the canvas) is let go exactly once on every path: success,
// no decode(), decode() rejecting, no 2D context, a throw, an encode that answers null, and a job that is stopped.
// `makeShrinkQueue` runs one job at a time, first come first served, and lets go of a job that passes JOB_LIMIT_MS.

export const PREVIEW_WIDTH = 336;
export const PREVIEW_HEIGHT = 224;
export const PREVIEW_TYPE = "image/jpeg";
export const PREVIEW_QUALITY = 0.85;

/**
 * The limit of one running job (its read and its shrink together). A job is the same readFile call the page made
 * before plus one decode and one small encode; 10 s leaves room for a large picture on a slow disk, and one stuck
 * picture holds up the next preview by at most that long. A picture that passes it is shown as before (the original is
 * its preview). The limit is "at least 10 s": a suspended webview pauses script timers, so it then fires late.
 */
export const JOB_LIMIT_MS = 10_000;

export interface Size {
  width: number;
  height: number;
}

/** Fits inside 336 × 224, keeps the shape, is never larger; each side is at least 1 px. */
export function fitPreview(width: number, height: number): Size {
  const scale = Math.min(PREVIEW_WIDTH / width, PREVIEW_HEIGHT / height, 1);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export interface ShrinkDeps {
  image: () => HTMLImageElement;
  canvas: () => HTMLCanvasElement;
}

export const browserDeps: ShrinkDeps = {
  image: () => new Image(),
  canvas: () => document.createElement("canvas"),
};

/** `blob` is the preview; `size` is the original's size when `blob` is a small copy, else null. */
export interface Preview {
  blob: Blob;
  size: Size | null;
}

export async function shrinkPicture(
  original: Blob,
  deps: ShrinkDeps = browserDeps,
  signal?: AbortSignal,
): Promise<Preview> {
  const fallback: Preview = { blob: original, size: null };
  if (signal?.aborted) return fallback;

  let img: HTMLImageElement | null = null;
  let url: string | null = null;
  let srcSet = false;
  let srcGone = false;
  let urlGone = false;
  let canvas: HTMLCanvasElement | null = null;
  let canvasGone = false;
  let stopped = false;
  let endEncode: ((blob: Blob | null) => void) | null = null;
  let onStop: () => void = () => {};
  const stop = new Promise<"stopped">((resolve) => { onStop = () => resolve("stopped"); });

  const letGoOfImage = () => {
    if (img && srcSet && !srcGone) {
      srcGone = true;
      img.removeAttribute("src");
    }
    if (url !== null && !urlGone) {
      urlGone = true;
      URL.revokeObjectURL(url);
    }
  };
  const letGoOfCanvas = () => {
    if (canvas && !canvasGone) {
      canvasGone = true;
      canvas.width = 0;
      canvas.height = 0;
    }
  };
  const onAbort = () => {
    stopped = true;
    letGoOfImage();
    letGoOfCanvas();
    endEncode?.(null);
    onStop();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    img = deps.image();
    if (typeof img.decode !== "function") return fallback;
    url = URL.createObjectURL(original);
    img.src = url;
    srcSet = true;
    await Promise.race([img.decode(), stop]);
    if (stopped) return fallback;

    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!(nw > 0) || !(nh > 0)) return fallback;
    const fit = fitPreview(nw, nh);
    if (fit.width === nw && fit.height === nh) return fallback;

    canvas = deps.canvas();
    canvas.width = fit.width;
    canvas.height = fit.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return fallback;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, fit.width, fit.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, fit.width, fit.height);
    letGoOfImage();

    const target = canvas;
    const blob = await Promise.race([
      new Promise<Blob | null>((resolve) => {
        endEncode = resolve;
        target.toBlob(resolve, PREVIEW_TYPE, PREVIEW_QUALITY);
      }),
      stop,
    ]);
    if (stopped || blob === null || blob === "stopped") return fallback;
    return { blob, size: { width: nw, height: nh } };
  } catch {
    return fallback;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    letGoOfImage();
    letGoOfCanvas();
  }
}

export interface ShrinkQueue {
  add(
    read: () => Promise<Uint8Array | null>,
    type: string,
    answer: (preview: Preview | null) => void,
  ): () => void;
  pending(): number;
}

interface Job {
  read: () => Promise<Uint8Array | null>;
  type: string;
  answer: (preview: Preview | null) => void;
  state: "waiting" | "running" | "dropped";
  limited: boolean;
  answered: boolean;
  blob: Blob | null;
  timer: ReturnType<typeof setTimeout> | null;
  stop: AbortController;
}

const noRead = () => Promise.resolve<Uint8Array | null>(null);
const noAnswer = () => {};

export function makeShrinkQueue(deps: ShrinkDeps = browserDeps): ShrinkQueue {
  const waiting: Job[] = [];
  let running: Job | null = null;

  // The `drop` a job's block keeps reaches the job, so a job that is over lets go of everything it holds.
  const forget = (job: Job) => {
    job.blob = null;
    job.read = noRead;
    job.answer = noAnswer;
  };

  const give = (job: Job, preview: Preview | null) => {
    if (job.answered) return;
    job.answered = true;
    const answer = job.answer;
    forget(job);
    answer(preview);
  };

  const finish = (job: Job, preview: Preview | null) => {
    if (job.answered) return;
    if (job.timer !== null) clearTimeout(job.timer);
    job.timer = null;
    running = null;
    try {
      give(job, preview);
    } finally {
      pump();
    }
  };

  const onLimit = (job: Job) => {
    job.timer = null;
    job.limited = true;
    job.stop.abort();
    running = null;
    try {
      if (job.blob) give(job, { blob: job.blob, size: null });
    } finally {
      pump();
    }
  };

  const run = (job: Job) => {
    job.state = "running";
    running = job;
    job.timer = setTimeout(() => onLimit(job), JOB_LIMIT_MS);
    let read: Promise<Uint8Array | null>;
    try {
      read = job.read();
    } catch {
      read = Promise.reject(new Error("read failed"));
    }
    job.read = noRead;
    read.then(
      (bytes) => {
        if (job.limited) {
          if (bytes === null) give(job, null);
          else give(job, { blob: new Blob([bytes], { type: job.type }), size: null });
          return;
        }
        if (bytes === null) {
          finish(job, null);
          return;
        }
        const blob = new Blob([bytes], { type: job.type });
        job.blob = blob;
        void shrinkPicture(blob, deps, job.stop.signal).then((preview) => {
          if (!job.limited) finish(job, preview);
        });
      },
      () => {
        if (job.limited) give(job, null);
        else finish(job, null);
      },
    );
  };

  function pump() {
    if (running) return;
    const next = waiting.shift();
    if (next) run(next);
  }

  return {
    add(read, type, answer) {
      const job: Job = {
        read, type, answer, state: "waiting", limited: false, answered: false, blob: null, timer: null,
        stop: new AbortController(),
      };
      waiting.push(job);
      pump();
      return () => {
        if (job.state !== "waiting") return;
        const i = waiting.indexOf(job);
        if (i >= 0) waiting.splice(i, 1);
        job.state = "dropped";
        forget(job);
      };
    },
    pending: () => waiting.length + (running ? 1 : 0),
  };
}
