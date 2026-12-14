// The open build reads the meeting's creation answer without touching
// packages/core: the open Vite and vitest configs hand core's relay-events.ts
// the app's createTap.ts in place of `@tauri-apps/plugin-http`, and the tap
// passes every call through, reading only a successful `POST …/api/events`
// answer from a copy of its body. What the tap records and what it leaves
// alone (fakes injected, no plugin), which import the redirect takes, the
// lines of core it relies on, and that the team build's configs do not name it.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { TAP_MARKER, fetch as shippedFetch, makeCreateTap } from "@/modules/capture/activity/direct/createTap";
import { resolveTap } from "../../../../../../createTap.vite";

const APP = (rel: string) => fileURLToPath(new URL(`../../../../../../${rel}`, import.meta.url));
const read = (rel: string) => fs.readFileSync(APP(rel), "utf8");

const ANSWER = { id: "m-0123456789abcdef0123456789abcdef", hours: { balance_min: 142, warning: false }, photos: { left: 80 }, access: "acc-test" };
const AT = Date.UTC(2026, 10, 25, 9, 0, 0);
const json = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function tap(answer: () => Promise<Response> | Response) {
  const real = vi.fn(async () => answer());
  const record = vi.fn();
  const f = makeCreateTap(real as unknown as typeof fetch, record, () => AT);
  return { f, real, record };
}

describe("makeCreateTap", () => {
  it("a successful create: the body is recorded once with the moment, and the caller still reads the same untouched answer", async () => {
    const { f, real, record } = tap(() => json(200, ANSWER));
    const init = { method: "POST", headers: { Authorization: "Bearer k" }, body: "{}" };
    const res = await f("https://gw.example.test/api/events", init);
    expect(real.mock.calls).toEqual([["https://gw.example.test/api/events", init]]);
    expect(record.mock.calls).toEqual([[ANSWER, AT]]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ANSWER);
  });

  const NOT_RECORDED: Array<[what: string, url: string, method: string, status: number]> = [
    ["a GET of /api/events", "https://gw.example.test/api/events", "GET", 200],
    ["the end of an event (DELETE)", "https://gw.example.test/api/events/m-1", "DELETE", 200],
    ["a photo (POST …/describe)", "https://gw.example.test/api/events/m-1/describe", "POST", 200],
    ["the extend (POST …/extend)", "https://gw.example.test/api/events/m-1/extend", "POST", 200],
    ["another path that starts the same", "https://gw.example.test/api/eventsx", "POST", 200],
    ["a refused create (402)", "https://gw.example.test/api/events", "POST", 402],
    ["a refused create (409)", "https://gw.example.test/api/events", "POST", 409],
    ["a failed create (500)", "https://gw.example.test/api/events", "POST", 500],
  ];
  for (const [what, url, method, status] of NOT_RECORDED) {
    it(`${what}: passed through, nothing recorded`, async () => {
      const { f, record } = tap(() => json(status, ANSWER));
      const res = await f(url, { method });
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual(ANSWER);
      expect(record).not.toHaveBeenCalled();
    });
  }

  it("a create whose body is not JSON: nothing recorded, the answer handed on unread", async () => {
    const { f, record } = tap(() => json(200, "not json"));
    const res = await f("https://gw.example.test/api/events", { method: "POST" });
    expect(record).not.toHaveBeenCalled();
    expect(await res.text()).toBe("not json");
  });

  it("a record that throws never breaks the create", async () => {
    const { f, record } = tap(() => json(200, ANSWER));
    record.mockImplementation(() => { throw new Error("boom"); });
    const res = await f("https://gw.example.test/api/events", { method: "POST" });
    expect(await res.json()).toEqual(ANSWER);
  });

  it("a network failure reaches the caller unchanged, and nothing is recorded", async () => {
    const failure = new TypeError("network down");
    const { f, record } = tap(() => Promise.reject(failure));
    await expect(f("https://gw.example.test/api/events", { method: "POST" })).rejects.toBe(failure);
    expect(record).not.toHaveBeenCalled();
  });
});

describe("resolveTap: only core's relay-events.ts gets the tap, and only for the plugin", () => {
  const TAP = /\/src\/modules\/capture\/activity\/direct\/createTap\.ts$/;
  it("core's relay-events.ts asking for @tauri-apps/plugin-http gets the tap (posix and Windows paths)", () => {
    expect(resolveTap("@tauri-apps/plugin-http", "/w/repo/packages/core/src/lib/relay-events.ts")).toMatch(TAP);
    expect(resolveTap("@tauri-apps/plugin-http", "C:\\w\\repo\\packages\\core\\src\\lib\\relay-events.ts")).toMatch(TAP);
  });

  it("every other importer, every other specifier and no importer get nothing", () => {
    for (const importer of [
      "/w/repo/apps/capture/src/modules/capture/lib/visionApi.ts",
      "/w/repo/apps/capture/src/modules/capture/activity/direct/createTap.ts",
      "/w/repo/packages/core/src/lib/sync-api.ts",
      "/w/repo/packages/core/src/lib/assist-api.ts",
      "/w/repo/packages/core/src/lib/batch-jobs.ts",
      "/w/repo/packages/core/src/lib/relay-events.test.ts",
    ]) expect(resolveTap("@tauri-apps/plugin-http", importer), importer).toBeNull();
    expect(resolveTap("@tauri-apps/api/core", "/w/repo/packages/core/src/lib/relay-events.ts")).toBeNull();
    expect(resolveTap("@tauri-apps/plugin-http", undefined)).toBeNull();
  });

  it("the dev server's query suffixes and /@fs/ prefix still find core's relay-events.ts; a query alone never does", () => {
    for (const importer of [
      "/w/repo/packages/core/src/lib/relay-events.ts?v=1a2b3c4d",
      "/w/repo/packages/core/src/lib/relay-events.ts?t=1700000000000",
      "/@fs/w/repo/packages/core/src/lib/relay-events.ts?import",
    ]) expect(resolveTap("@tauri-apps/plugin-http", importer), importer).toMatch(TAP);
    expect(resolveTap("@tauri-apps/plugin-http", "/w/repo/packages/core/src/lib/sync-api.ts?x=/packages/core/src/lib/relay-events.ts")).toBeNull();
  });
});

describe("the marker the build check reads", () => {
  it("the shipped fetch carries the one marker, and no other file of the app's or core's source holds it", () => {
    expect(TAP_MARKER).toBe("arvid-open-create-tap");
    expect(shippedFetch.name).toBe(TAP_MARKER);
    const holders = (dir: string) => (fs.readdirSync(APP(dir), { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && fs.readFileSync(`${APP(dir)}/${f}`, "utf8").includes(TAP_MARKER))
      .map((f) => `${dir}/${f.replaceAll("\\", "/")}`);
    expect([...holders("src"), ...holders("../../packages/core/src")]).toEqual(["src/modules/capture/activity/direct/createTap.ts"]);
  });
});

describe("the lines the tap relies on", () => {
  it("core's relay-events.ts still imports the plugin's fetch and creates with a POST to /api/events through it", () => {
    const core = read("../../packages/core/src/lib/relay-events.ts");
    expect(core).toMatch(/^import \{ fetch as tauriFetch \} from "@tauri-apps\/plugin-http";$/m);
    expect(core).toMatch(/u\.pathname = "\/api\/events";[\s\S]*?await tauriFetch\(u\.toString\(\), \{\s*method: "POST",/);
  });

  it("the open build's two configs add the tap; the team build's two configs do not name it", () => {
    for (const file of ["vite.open.config.ts", "vitest.open.config.ts"]) expect(read(file), file).toMatch(/createTapPlugin\(\)/);
    for (const file of ["vite.config.ts", "vitest.config.ts"]) expect(read(file), file).not.toMatch(/createTap/);
  });
});
