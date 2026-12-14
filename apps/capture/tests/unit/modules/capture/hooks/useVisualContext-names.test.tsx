// @vitest-environment jsdom
// What a described photo leaves in the meeting's session log: the `visual` line `described` names the photo's file and
// never a model, whatever the describer answered. On an Arvid account and in the full build the describer is the shared
// vision describer, which answers the model; a company's own cloud answers none, and its line stays as it always was.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { Document: 1 },
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  writeTextFile: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
}));

import { useVisualContext } from "@/modules/capture/hooks/useVisualContext";
import { makeDescribeImage as makeAccountDescribe, resetVisionLatch } from "@/modules/capture/activity/direct/accountDescribe";
import { makeDescribeImage as makeGatewayDescribe } from "@/modules/capture/lib/visionApi";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { _resetAccountBalanceForTests } from "@/modules/capture/activity/direct/accountBalance";
import type { DescribeImage } from "@/modules/capture/lib/visualContext";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";
const STARTED = new Date(Date.UTC(2026, 11, 5, 9));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const answer = () => new Response(
  JSON.stringify({ description: "A whiteboard.", vendor: "vertex_vision", region: "europe-west4", model: "gemini-3.5-flash", latencyMs: 5 }),
  { status: 200, headers: { "Content-Type": "application/json" } },
);
const common = { lang: "en", context: () => ({ history: [] }), encode: async () => wire, fetchImpl: vi.fn(async () => answer()) as unknown as typeof fetch };

beforeEach(() => { _resetAccountBalanceForTests(); beginCloudMeeting(); resetVisionLatch(); });
afterEach(() => { cleanup(); });

/** One photo through the hook with this describer; the hook's `visual` trace lines. */
async function describedLines(describe: DescribeImage) {
  const onTrace = vi.fn();
  const { result } = renderHook(() => useVisualContext({ sessionName: "capture", startedAt: STARTED, live: true, rootDir: "Arvid/events", describe, onTrace }));
  act(() => { result.current.addImage(PNG, "image/png", "paste"); });
  await waitFor(() => expect(result.current.entries[0]?.status).toBe("described"));
  return onTrace.mock.calls.filter(([type]) => type === "visual").map(([, data]) => data as Record<string, unknown>);
}

describe("the session log's line for a described photo", () => {
  it("names no model on an Arvid account and in the full build, whose describer answers one", async () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(ID, "acc-test");
    const account = makeAccountDescribe({ baseUrl: "", token: "", invoke: vi.fn() as never, ...common });
    const fullBuild = makeGatewayDescribe({ baseUrl: SERVER, token: "tok-test", ...common });
    const seen: Record<string, Array<Record<string, unknown>>> = {};
    for (const [where, describe] of [["Arvid account", account], ["full build", fullBuild]] as const) {
      seen[where] = await describedLines(describe);
      cleanup();
    }
    const only = [{ at: "described", file: "photo_01.png" }];
    expect({
      "Arvid account": seen["Arvid account"].filter((l) => l.at === "described"),
      "full build": seen["full build"].filter((l) => l.at === "described"),
    }).toEqual({ "Arvid account": only, "full build": only });
    expect(Object.values(seen).flat().filter((l) => "model" in l)).toEqual([]);
    expect(JSON.stringify(seen)).not.toContain("gemini");
  });

  it("on a company's own cloud stays the file alone, as before", async () => {
    const ownCloud = makeAccountDescribe({ baseUrl: "", token: "", invoke: vi.fn(async () => ({ text: "A whiteboard." })), ...common });
    const lines = await describedLines(ownCloud);
    expect(lines.filter((l) => l.at === "described")).toEqual([{ at: "described", file: "photo_01.png" }]);
  });
});
