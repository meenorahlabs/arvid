// The four keys that say whose meeting it is, on which computer, that it is private and what made it. They come after
// recordedBy, in a fixed order; each nested record is written from its known keys only, so nothing else the app holds
// (a name, a token, a vendor, a region) can reach meeting.json through them. A meeting on the Arvid platform names
// only the platform and the profile's number; a company's own cloud names its service and model.
import { describe, expect, it } from "vitest";
import { metadataToJson, type MeetingMetadata } from "@/lib/meeting-metadata";

const DEVICE = "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a";
const read = (meta: unknown) => JSON.parse(metadataToJson(meta as MeetingMetadata)) as Record<string, unknown>;

describe("the stamp keys in meeting.json", () => {
  it("come after recordedBy in the order owner, deviceId, visibility, madeWith, each record's keys in a fixed order", () => {
    const text = metadataToJson({
      madeWith: {
        pictures: { profile: 4, service: "arvid-platform" },
        transcript: { service: "arvid-platform", profile: 4 },
        summary: { profile: 4, service: "arvid-platform" },
      },
      visibility: "private",
      deviceId: DEVICE,
      owner: { person: "17", account: "a-fjordlys", kind: "arvid-account" },
      name: "Kundemøte Fjordlys",
      startedAt: "2026-12-05T09:00:00.000Z",
      appVersion: "0.1.7",
      recordedBy: "arvid-open",
    } as MeetingMetadata);
    expect(text).toBe([
      "{",
      '  "schemaVersion": 2,',
      '  "name": "Kundemøte Fjordlys",',
      '  "startedAt": "2026-12-05T09:00:00.000Z",',
      '  "appVersion": "0.1.7",',
      '  "recordedBy": "arvid-open",',
      '  "owner": {',
      '    "kind": "arvid-account",',
      '    "account": "a-fjordlys",',
      '    "person": "17"',
      "  },",
      `  "deviceId": "${DEVICE}",`,
      '  "visibility": "private",',
      '  "madeWith": {',
      '    "transcript": {',
      '      "service": "arvid-platform",',
      '      "profile": 4',
      "    },",
      '    "summary": {',
      '      "service": "arvid-platform",',
      '      "profile": 4',
      "    },",
      '    "pictures": {',
      '      "service": "arvid-platform",',
      '      "profile": 4',
      "    }",
      "  }",
      "}",
      "",
    ].join("\n"));
  });

  it("writes an owner from its kind's own keys only, and no owner for a kind it does not know", () => {
    const google = read({ owner: { email: "ola@fjordlys.example", company: "fjordlys.example", id: "google:1047", kind: "google", name: "Ola", sub: "1047", refreshToken: "rt-1" } }).owner;
    expect(google).toEqual({ kind: "google", id: "google:1047", email: "ola@fjordlys.example", company: "fjordlys.example" });
    expect(Object.keys(google as object)).toEqual(["kind", "id", "email", "company"]);
    expect(read({ owner: { kind: "microsoft", id: "microsoft:2f1e0d9c-8b7a-4655-9443-322110fedcba:7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d", email: "kari@fjordlys.example", account: "a-x", person: "3" } }).owner)
      .toEqual({ kind: "microsoft", id: "microsoft:2f1e0d9c-8b7a-4655-9443-322110fedcba:7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d", email: "kari@fjordlys.example" });
    expect(read({ owner: { kind: "arvid-account", account: "a-fjordlys", person: "17", email: "kari@fjordlys.example", id: "x", company: "y" } }).owner)
      .toEqual({ kind: "arvid-account", account: "a-fjordlys", person: "17" });
    expect(read({ owner: { kind: "arvid-account" } }).owner).toEqual({ kind: "arvid-account" });
    expect(read({ owner: { kind: "google", id: "", email: "ola@fjordlys.example", company: 7 } }).owner).toEqual({ kind: "google", email: "ola@fjordlys.example" });
    for (const owner of [{ kind: "apple", email: "ola@fjordlys.example" }, { email: "ola@fjordlys.example" }, "kari", null, 7]) {
      expect("owner" in read({ name: "x", owner }), JSON.stringify(owner)).toBe(false);
    }
  });

  it("writes madeWith from the three services only: a profile number only for the Arvid platform, a model only for a company's own cloud", () => {
    expect(read({ madeWith: {
      transcript: { service: "arvid-platform", profile: 4, model: "gemini-3.5-transcribe-live", vendor: "google", region: "europe-west4", name: "Standard" },
      summary: { service: "google-vertex", model: "gemini-3.5-flash", profile: 4, region: "eu" },
      pictures: { service: "azure", model: "fjordlys-chat", vendor: "azure" },
      notes: { service: "arvid-platform", profile: 1 },
    } }).madeWith).toEqual({
      transcript: { service: "arvid-platform", profile: 4 },
      summary: { service: "google-vertex", model: "gemini-3.5-flash" },
      pictures: { service: "azure", model: "fjordlys-chat" },
    });
    for (const profile of [0, -1, 2.5, "4", Number.NaN, Number.POSITIVE_INFINITY, null]) {
      expect(read({ madeWith: { transcript: { service: "arvid-platform", profile } } }).madeWith, String(profile))
        .toEqual({ transcript: { service: "arvid-platform" } });
    }
    for (const model of ["", 5, null]) {
      expect(read({ madeWith: { summary: { service: "azure", model } } }).madeWith, String(model)).toEqual({ summary: { service: "azure" } });
    }
    for (const madeWith of [{ transcript: { service: "openai", model: "x" } }, { transcript: { model: "x" } }, { transcript: "arvid-platform" }, {}, "arvid-platform", null]) {
      expect("madeWith" in read({ name: "x", madeWith }), JSON.stringify(madeWith)).toBe(false);
    }
  });

  it("writes visibility only as team or private, and deviceId only as text", () => {
    expect(read({ visibility: "private" }).visibility).toBe("private");
    expect(read({ visibility: "team" }).visibility).toBe("team");
    for (const visibility of ["public", "Private", "Team", " team", "team ", "", true, null, 1]) {
      expect("visibility" in read({ name: "x", visibility }), String(visibility)).toBe(false);
    }
    expect(Object.keys(read({ recordedBy: "arvid-open", deviceId: DEVICE, visibility: "team", madeWith: { transcript: { service: "arvid-platform" } } })))
      .toEqual(["schemaVersion", "recordedBy", "deviceId", "visibility", "madeWith"]);
    expect(read({ deviceId: DEVICE }).deviceId).toBe(DEVICE);
    for (const deviceId of ["", 7, null]) expect("deviceId" in read({ name: "x", deviceId }), String(deviceId)).toBe(false);
  });

  it("a meta without the new keys is written byte for byte as before, with no visibility of its own", () => {
    const meta: MeetingMetadata = { name: "Hinge review", startedAt: "2026-11-20T10:15:00.000Z", appVersion: "1.2.3", recordedBy: "arvid-open" };
    expect(metadataToJson(meta)).toBe(JSON.stringify({ schemaVersion: 2, ...meta }, null, 2) + "\n");
    expect(metadataToJson({ ...meta, owner: undefined, deviceId: undefined, visibility: undefined, madeWith: undefined } as MeetingMetadata))
      .toBe(metadataToJson(meta));
  });
});
