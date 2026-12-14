// The examples of what the app and the platform say to each other about an added sound file are the platform's own, byte
// for byte, and the fake the other tests use takes no request that differs from them.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CALLS, FilePlatform, KEY, SERVER, offTheWire, type Step } from "../../../../helpers/fileWire";

const FILE = fileURLToPath(new URL("../../../../helpers/file-wire-examples.json", import.meta.url));

describe("the shared examples of the file wire", () => {
  it("are the ones the platform's tests hold: a change is made in both places", () => {
    expect(createHash("sha256").update(fs.readFileSync(FILE)).digest("hex")).toBe("2ef5d9b0545f2d1443bebc65ff6879df61a21869fee2dfd40a281ebd1d397427");
  });

  it("are the only requests the fake takes", async () => {
    const sent = (step: Step, body: unknown) => offTheWire(step, body === null ? undefined : JSON.stringify(body));
    for (const step of Object.keys(CALLS) as Step[]) for (const [name, body] of Object.entries(CALLS[step].requests)) expect(sent(step, body), `${step} ${name}`).toBeNull();
    const first = CALLS.create.requests.first as { file: object };
    const { pipeline: _left, ...short } = first as Record<string, unknown>;
    expect(sent("create", { ...first, topic: "Prices" })).toBe("create: topic");
    expect(sent("create", short)).toBe("create: pipeline");
    expect(sent("create", { ...first, file: { ...first.file, name: "x" } })).toBe("create: file.name");
    expect(sent("create", { ...first, file: { kind: "m4a", bytes: 1, seconds: 1 } })).toBe("create: file.photos");
    expect(sent("create", { ...first, file: { ...first.file, bytes: "21403541" } })).toBe("create: file.bytes");
    expect([sent("create", null), sent("saved", {}), sent("go", {})]).toEqual(["create: needs a body", "saved: takes no body", null]);
    const platform = new FilePlatform();
    const call = (method: string, path: string, body?: string) => platform.fetch(`${SERVER}${path}`, { method, body, headers: { authorization: `Bearer ${KEY}` } });
    await expect(call("POST", "/api/events", JSON.stringify(short))).rejects.toThrow("create: pipeline");
    await expect(call("GET", "/api/events")).rejects.toThrow("no such call");
    expect([platform.refused.length, platform.events]).toEqual([2, []]);
  });
});
