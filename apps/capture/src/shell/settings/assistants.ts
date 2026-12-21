// Settings' "Use your meetings in Claude and Codex" part, the data side: one ask to Rust each
// time Settings opens (`index_assistants_get`: the two lines to run and whether the Claude app's plugin can find this
// Arvid). Arvid runs neither program: Copy puts a line (or the build's marketplace name) on the clipboard and says
// whether that worked, "The full guide" opens one https page. No timer, nothing read back from the clipboard.
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { PLUGIN } from "@/components/blocks/plugin-page";

export const ASSISTANTS_COMMAND = "index_assistants_get";
export const ASSISTANTS_HELP_URL = PLUGIN.page;

/** Rust's `AssistantsView`, field for field. */
export interface AssistantsView {
  claude: string;
  codex: string;
  /** False when the plugin of this build already finds this Arvid's helper: then no line is offered. */
  copy_needed: boolean;
  /** True when this build gives the plugin update notice and the plugin on this computer last started Arvid's tools at an older version: Settings shows the update line. */
  plugin_old: boolean;
}

export interface Assistants {
  /** null while Settings is closed, before the answer and after a refusal. */
  view: AssistantsView | null;
  /** Resolves true once the clipboard took the line; false when it did not (or there is no view). */
  copy(which: "claude" | "codex" | "marketplace"): Promise<boolean>;
  openHelp(): void;
}

export function useAssistants(open: boolean): Assistants {
  const [view, setView] = useState<AssistantsView | null>(null);

  useEffect(() => {
    if (!open) {
      setView(null);
      return;
    }
    let live = true;
    void (async () => {
      try {
        const answer = await invoke<AssistantsView>(ASSISTANTS_COMMAND);
        // Anything that is not an object is no answer (a bare mocked invoke gives undefined).
        if (live) setView(typeof answer === "object" && answer !== null ? answer : null);
      } catch {
        if (live) setView(null);
      }
    })();
    return () => { live = false; };
  }, [open]);

  const copy = useCallback(
    async (which: "claude" | "codex" | "marketplace"): Promise<boolean> => {
      if (view === null) return false;
      const line = which === "marketplace" ? (PLUGIN.marketplace ?? "") : view[which];
      if (line === "") return false;
      try {
        await writeText(line);
        return true;
      } catch {
        return false;
      }
    },
    [view],
  );

  const openHelp = useCallback(() => {
    void Promise.resolve(openUrl(ASSISTANTS_HELP_URL)).catch(() => {});
  }, []);

  return { view, copy, openHelp };
}
