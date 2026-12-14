// The open twin of mainCapability.ts: the open build ships its main-window
// capability inline in tauri.open.conf.json, as "open-main".
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function mainCapability(): { identifier: string; permissions: unknown[] } {
  const path = fileURLToPath(new URL("../../tauri.open.conf.json", import.meta.url));
  const conf = JSON.parse(readFileSync(path, "utf-8"));
  const inline = conf.app.security.capabilities.find((c: unknown) => typeof c === "object" && (c as { identifier?: string }).identifier === "open-main");
  return inline;
}
