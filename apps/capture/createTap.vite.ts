import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

// The open build reads an account meeting's creation answer without touching
// packages/core: core's relay-events.ts asks for `@tauri-apps/plugin-http`, and
// this plugin hands it the app's createTap.ts instead, which passes every call
// to the plugin's own fetch and reads only the creation answer.
const TAP = path.join(path.dirname(fileURLToPath(import.meta.url)), "src/modules/capture/activity/direct/createTap.ts");
const CORE_RELAY = "/packages/core/src/lib/relay-events.ts";

/**
 * The tap's absolute path when core's relay-events.ts asks for the plugin, else
 * null. Vite's dev ids carry `?v=`, `?t=` or `?import`, so everything from the
 * first `?` is cut off; the suffix match also takes Vite's `/@fs/` ids, and it
 * would miss a `node_modules/@arvid/core/...` path, which only
 * `resolve.preserveSymlinks` would give (no config sets it).
 */
export function resolveTap(source: string, importer: string | undefined): string | null {
  if (source !== "@tauri-apps/plugin-http" || !importer) return null;
  const file = importer.split("?")[0].replaceAll("\\", "/");
  return file.endsWith(CORE_RELAY) ? TAP : null;
}

export function createTapPlugin(): Plugin {
  return { name: "arvid-create-tap", enforce: "pre", resolveId: resolveTap };
}
