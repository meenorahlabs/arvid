// What a described photo leaves behind on an Arvid account: the session log's photo line names no vendor, region or
// model, and the picture's record in meeting.json carries no model. The platform's answer still carries them; Arvid
// does not pass them on.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeDescribeImage, resetVisionLatch } from "@/modules/capture/activity/direct/accountDescribe";
import { beginAccountMeeting, beginCloudMeeting, setAccountEvent } from "@/modules/capture/activity/direct/accountMeeting";
import { _resetAccountBalanceForTests, readCreateAnswer } from "@/modules/capture/activity/direct/accountBalance";
import { visualsProvenance, type VisualEntry } from "@/modules/capture/lib/visualContext";
import { metadataToJson, type MeetingVisual } from "@/lib/meeting-metadata";
import type { WireImage } from "@/modules/capture/lib/imageWire";

const SERVER = "https://gw.example.test";
const ID = "m-0123456789abcdef0123456789abcdef";
const AT = Date.UTC(2026, 11, 5, 9, 0, 0);
const wire = { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", reencoded: false } as WireImage;
const input = { bytes: new Uint8Array([9]), mime: "image/png", takenAt: new Date(AT) };

beforeEach(() => { _resetAccountBalanceForTests(); beginCloudMeeting(); resetVisionLatch(); });

describe("the names a described photo leaves behind (Arvid account)", () => {
  it("the photo's log line names no vendor, region or model", async () => {
    beginAccountMeeting({ server: SERVER, key: "arvid_ck_test" });
    setAccountEvent(ID, "acc-test");
    readCreateAnswer({ id: ID, hours: { balance_min: 142, warning: false }, photos: { left: 80 } }, AT);
    const onTrace = vi.fn();
    const describe = makeDescribeImage({
      baseUrl: "", token: "", lang: "en",
      context: () => ({ history: [] }),
      fetchImpl: vi.fn(async () => new Response(
        JSON.stringify({ description: "A whiteboard.", vendor: "vertex_vision", region: "europe-west4", model: "gemini-3.5-flash", latencyMs: 5 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch,
      encode: async () => wire,
      invoke: vi.fn() as never,
      onTrace,
    });
    await expect(describe(input)).resolves.toMatchObject({ text: "A whiteboard." });
    const ok = onTrace.mock.calls.map(([, data]) => data as Record<string, unknown>).filter((d) => d.at === "ok");
    expect(ok).toHaveLength(1);
    expect(["vendor", "region", "model"].filter((k) => k in ok[0])).toEqual([]);
    const text = JSON.stringify(onTrace.mock.calls);
    for (const never of ["vertex_vision", "europe-west4", "gemini"]) expect(text).not.toContain(never);
  });

  it("a picture's record in meeting.json carries no model, whatever the describer said", () => {
    const entry = { id: "p1", file: "photo_01.png", takenAt: new Date(AT), source: "paste", status: "described", text: "A whiteboard.", model: "gemini-3.5-flash" } as VisualEntry;
    const records = visualsProvenance([entry]);
    expect(records).toEqual([{ file: "photo_01.png", takenAt: new Date(AT).toISOString(), source: "paste", status: "described" }]);
    expect(metadataToJson({ visuals: records as MeetingVisual[] })).not.toContain("model");
  });
});
