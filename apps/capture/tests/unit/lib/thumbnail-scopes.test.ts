// The Meetings page reads a meeting's saved smaller copy, `<meetings folder>/events/<id>/.thumbnails/<name>.jpg`. On the
// Mac, Tauri's glob does not match a name starting with a dot inside `**`, so each build's main window names the
// `.thumbnails` folder literally, in its own meetings folder, exactly once, under fs:allow-read-file; no other scope of
// the main window names a dot folder or a wider dot pattern, and the opener's URL list stays the two system-settings
// addresses (the plugin page opens through opener:default, as Settings' link always has). A static check of the closed
// build's default.json and the open and staging configs' inline "open-main".
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

type Allow = Record<string, string>;
type Permission = string | { identifier: string; allow?: Allow[] };
const json = (rel: string) => JSON.parse(fs.readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../..", rel), "utf8"));
const inlineMain = (rel: string): Permission[] =>
  json(rel).app.security.capabilities.find((c: unknown) => typeof c === "object" && (c as { identifier?: string }).identifier === "open-main").permissions;
const BUILDS: Array<{ name: string; root: string; permissions: Permission[] }> = [
  { name: "closed (capabilities/default.json)", root: "arvid-capture", permissions: json("src-tauri/capabilities/default.json").permissions },
  { name: "open (tauri.open.conf.json)", root: "Arvid", permissions: inlineMain("tauri.open.conf.json") },
  { name: "staging (tauri.staging.conf.json)", root: "Arvid Staging", permissions: inlineMain("tauri.staging.conf.json") },
];
const scoped = (permissions: Permission[]) =>
  permissions.flatMap((p) => (typeof p === "string" ? [] : (p.allow ?? []).flatMap((a) => Object.values(a).map((v) => ({ id: p.identifier, v })))));

describe("the saved copies' read scope", () => {
  it("each build's main window may read its own meetings folder's .thumbnails, named literally, once", () => {
    for (const b of BUILDS) {
      const hits = scoped(b.permissions).filter((s) => s.v.includes(".thumbnails"));
      expect(hits, b.name).toStrictEqual([{ id: "fs:allow-read-file", v: `$DOCUMENT/${b.root}/events/*/.thumbnails/*` }]);
    }
  });

  it("no other scope of the main window names a dot folder or a dot pattern", () => {
    for (const b of BUILDS) {
      const dotted = scoped(b.permissions).filter((s) => /(^|[\\/])\.|\*\.\*|\{\./.test(s.v) && !s.v.startsWith("x-apple."));
      expect(dotted.map((s) => s.v), b.name).toStrictEqual([`$DOCUMENT/${b.root}/events/*/.thumbnails/*`]);
    }
  });

  it("the opener's URL list is the two system-settings addresses in every build", () => {
    for (const b of BUILDS) {
      const urls = b.permissions.filter((p): p is Exclude<Permission, string> => typeof p !== "string" && p.identifier === "opener:allow-open-url");
      expect(urls.flatMap((p) => p.allow ?? []), b.name).toStrictEqual([
        { url: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture" },
        { url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone" },
      ]);
    }
  });
});
