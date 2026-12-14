// Settings' "Use your meetings in Claude and Codex" part: pure display over props (shell rule 1:
// no useShell(), no Tauri import). A line to copy is never shown: the two Copy buttons appear only while the plugin
// cannot find this Arvid (`copy_needed`), and "Copied" is said once the clipboard took the line.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { PLUGIN } from "@/components/blocks/plugin-page";
import type { Translate } from "../i18n";
import type { AssistantsView } from "./assistants";

const COPIED_MS = 2000;

export function AssistantsSection({
  view,
  t,
  onCopy,
  onOpenHelp,
}: {
  view: AssistantsView | null;
  t: Translate;
  onCopy(which: "claude" | "codex"): Promise<boolean>;
  onOpenHelp(): void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const copy = (which: "claude" | "codex") => {
    void onCopy(which).then((ok) => {
      if (!ok || !alive.current) return;
      if (timer.current !== null) clearTimeout(timer.current);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    });
  };

  return (
    <section aria-labelledby="assistants-title" className="flex flex-col gap-2 border-t border-border/70 pt-4">
      <h3 id="assistants-title" className="text-sm font-medium">{t("shell.settings.assistantsTitle")}</h3>
      <p className="text-sm text-muted-foreground">{t("shell.settings.assistantsText", { plugin: PLUGIN.name })}</p>
      <div>
        <Button variant="outline" size="sm" onClick={onOpenHelp}>{t("shell.settings.assistantsHelp")}</Button>
      </div>
      {view?.copy_needed === true && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => copy("claude")}>{t("shell.settings.assistantsCopyClaude")}</Button>
          <Button variant="outline" size="sm" onClick={() => copy("codex")}>{t("shell.settings.assistantsCopyCodex")}</Button>
          {/* Always there, empty until the line is copied: a live region that appears with its text is often not read aloud. */}
          <span role="status" className="text-xs text-muted-foreground">{copied ? t("shell.settings.assistantsCopied") : ""}</span>
        </div>
      )}
    </section>
  );
}
