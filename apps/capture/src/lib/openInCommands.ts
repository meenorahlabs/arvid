// The one webview file that names the two commands of "Open in…": `assistant_links_get`, asked with no arguments, and
// `assistant_open` with `{ app, text }`. It hands back what Rust answers, as it is, and a refusal as the rejection it
// is: the places that use it read the answer strictly and drop a refusal. Main only (never a secondary window).
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { AssistantKey } from "@/lib/assistantLink";

export type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface OpenInCommands {
  links(): Promise<unknown>;
  open(app: AssistantKey, text: string): Promise<unknown>;
}

export function openInCommandsOver(invoke: Invoke): OpenInCommands {
  return {
    links: () => invoke("assistant_links_get"),
    open: (app, text) => invoke("assistant_open", { app, text }),
  };
}

export const openInCommands: OpenInCommands = openInCommandsOver(tauriInvoke);
