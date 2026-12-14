import { describe, it, expect, vi, afterEach } from "vitest";
import { withTimeout, httpStatusOf } from "@/modules/capture/lib/uploadClient";

afterEach(() => { vi.useRealTimers(); });

// A fetch that never answers on its own — it only settles when aborted.
const hangingFetch = ((_input: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  })) as unknown as typeof fetch;

describe("withTimeout", () => {
  it("aborts a request that outlives its budget", async () => {
    vi.useFakeTimers();
    const p = withTimeout(hangingFetch, 1000)("https://x/api/jobs/J");
    const settled = expect(p).rejects.toThrow("aborted");
    await vi.advanceTimersByTimeAsync(1001);
    await settled;
  });

  it("passes a response through untouched when it answers in time", async () => {
    const ok = vi.fn(async () => new Response("hi", { status: 200 })) as unknown as typeof fetch;
    const res = await withTimeout(ok, 1000)("https://x/api/jobs/J", { method: "GET" });
    expect(await res.text()).toBe("hi");
    expect((ok as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("aborts during the body phase, not just while waiting on headers", async () => {
    vi.useFakeTimers();
    // Headers resolve immediately; the body is a stream that never enqueues
    // anything on its own and only errors when the signal aborts — pins
    // "the body is read inside the budget", not just the initial fetch() call.
    const bodyPhaseFetch = ((_input: unknown, init?: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(c) {
              init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
            },
          }),
          { status: 200 },
        ),
      )) as unknown as typeof fetch;
    const p = withTimeout(bodyPhaseFetch, 1000)("https://x/api/jobs/J");
    const settled = expect(p).rejects.toThrow("aborted");
    await vi.advanceTimersByTimeAsync(1001);
    await settled;
  });

  it("clears the timer once the request completes", async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    const fastFetch = (async (_input: unknown, init?: RequestInit) => {
      capturedSignal = init?.signal as AbortSignal | undefined;
      return new Response("hi", { status: 200 });
    }) as unknown as typeof fetch;
    await withTimeout(fastFetch, 1000)("https://x/api/jobs/J");
    await vi.advanceTimersByTimeAsync(1001);
    expect(capturedSignal?.aborted).toBe(false);
  });
});

describe("httpStatusOf", () => {
  it("reads the status out of every core batch-jobs error message", () => {
    expect(httpStatusOf(new Error("create job failed (401) nope"))).toBe(401);
    expect(httpStatusOf(new Error("upload to GCS failed (403)"))).toBe(403);
    expect(httpStatusOf(new Error("start job failed (500)"))).toBe(500);
    expect(httpStatusOf(new Error("job status failed (404)"))).toBe(404);
    expect(httpStatusOf(new Error("result transcript.txt failed (404)"))).toBe(404);
  });
  it("is null for a network error, a timeout, or no error", () => {
    expect(httpStatusOf(new Error("aborted"))).toBeNull();
    expect(httpStatusOf(new TypeError("Failed to fetch"))).toBeNull();
    expect(httpStatusOf(null)).toBeNull();
  });
});
