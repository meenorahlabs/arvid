// `makeDescribeImage`'s shape over `ai_describe_image`: the same call the
// session makes in the full build, answered by the Rust command instead of the
// gateway. It reuses imageWire (the photo, fitted to the budget) and the
// transcript tail (the last committed lines, tagged YOU/THEM in a two-party
// meeting). There is nothing to latch: the latch functions do nothing.
//
// The call is raced against its own 95 s timer, 5 s past the Rust command's
// budget of 90 s (`src-tauri/src/ai/provider.rs` `DESCRIBE_BUDGET`), so Rust
// always answers first; a late answer is dropped.
//
// Never traced: the description, the error text, the transcript. The answer of a
// JPEG photo on a company's own Google also has `up` (which way was up in each
// look) and `look` (whose text was kept); both reach the trace line only when
// they have exactly the form Rust gives them, so no free text can get in.
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { encodeForWire, type WireImage } from "@/modules/capture/lib/imageWire";
import { transcriptTail, wireLang, type VisionDeps } from "@/modules/capture/lib/visionApi";
import type { DescribeImage } from "@/modules/capture/lib/visualContext";
import { langName } from "./langName";

export interface DirectDescribeDeps extends VisionDeps {
  invoke?: (cmd: string, args?: unknown) => Promise<unknown>;
}

/** How long the app waits for the Rust command, photo or screenshot. */
export const DESCRIBE_RACE_MS = 95_000;

export function resetVisionLatch(): void {}
export function visionDisabled(): boolean { return false; }

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

// Rust's `up`: one to three words, the first a direction or `none`, the others
// may also be `failed` or `timeout`. In JavaScript `$` without the `m` flag
// matches only at the very end, so a trailing line break does not pass.
const UP_FORM = /^(?:top|right|bottom|left|none)(?:,(?:top|right|bottom|left|none|failed|timeout)){0,2}$/;

/** The two facts for the trace line, or nothing unless both have Rust's form. */
function upFacts(answer: { up?: unknown; look?: unknown } | null): { up?: string; look?: number } {
  const up = answer?.up;
  const look = answer?.look;
  if (typeof up !== "string" || !UP_FORM.test(up)) return {};
  if (typeof look !== "number" || !Number.isInteger(look) || look < 1 || look > 3) return {};
  return { up, look };
}

type Outcome = { ok: unknown } | { fail: "timeout" | "error" };

export function makeDescribeImage(deps: DirectDescribeDeps): DescribeImage {
  const call = deps.invoke ?? (tauriInvoke as (cmd: string, args?: unknown) => Promise<unknown>);
  const encode = deps.encode ?? encodeForWire;
  const trace = (data: Record<string, unknown>): void => {
    try { deps.onTrace?.("vision", data); } catch { /* never break the describe path */ }
  };

  return async ({ bytes, mime, takenAt, kind }) => {
    const base = { takenAt: takenAt.toISOString(), bytes: bytes.byteLength };
    const fail = (reason: string): Error => {
      trace({ at: "error", ...base, reason });
      return new Error(`describe: ${reason}`);
    };

    let wire: WireImage;
    try { wire = await encode(bytes, mime); } catch { throw fail("encode"); }

    const ctx = deps.context();
    const name = (ctx.name ?? "").trim();
    const topic = (ctx.topic ?? "").trim();
    const req = {
      imageBase64: toBase64(wire.bytes),
      mime: wire.mime,
      langName: langName(wireLang(deps.lang)),
      ...(name ? { name } : {}),
      ...(topic ? { topic } : {}),
      transcriptTail: transcriptTail(ctx.history),
      ...(kind === "screenshot" ? { kind } : {}),
    };

    let settled = false;
    const outcome = await new Promise<Outcome>((resolve) => {
      const done = (o: Outcome) => { if (!settled) { settled = true; clearTimeout(timer); resolve(o); } };
      const timer = setTimeout(() => done({ fail: "timeout" }), DESCRIBE_RACE_MS);
      call("ai_describe_image", { req }).then((v) => done({ ok: v }), () => done({ fail: "error" }));
    });
    if ("fail" in outcome) throw fail(outcome.fail);
    const answer = outcome.ok as { text?: unknown; up?: unknown; look?: unknown } | null;
    const text = answer?.text;
    if (typeof text !== "string" || text.trim() === "") throw fail("bad-response");
    trace({ at: "ok", ...base, wireBytes: wire.bytes.byteLength, reencoded: wire.reencoded, tail: req.transcriptTail.length, ...upFacts(answer) });
    return { text };
  };
}
