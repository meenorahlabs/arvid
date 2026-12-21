// Settings' "Use your meetings in Claude and Codex" part: pure display over props (shell rule 1:
// no useShell(), no Tauri import). Form A (the Claude app's plugin can start this Arvid and the build names its
// marketplace): the Claude app's five steps with the marketplace name to copy, the last but one turning on Sync
// automatically, then Codex's line. Form B (the plugin cannot start this Arvid): Claude Code's line, then Codex's line.
// Without a marketplace name in form A: Codex only. While the plugin on this computer is old, one quiet line under the
// title says how to update it.
// Each button copies its own line and says "Copied" beside itself once the clipboard took it.
import { useEffect, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PLUGIN } from "@/components/blocks/plugin-page";
import type { Translate } from "../i18n";
import type { AssistantsView } from "./assistants";

const COPIED_MS = 2000;

type Which = "claude" | "codex" | "marketplace";

export function AssistantsSection({
  view,
  t,
  onCopy,
  onOpenHelp,
}: {
  view: AssistantsView | null;
  t: Translate;
  onCopy(which: Which): Promise<boolean>;
  onOpenHelp(): void;
}) {
  const [copied, setCopied] = useState<Which | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const copy = (which: Which) => {
    void onCopy(which).then((ok) => {
      if (!ok || !alive.current) return;
      if (timer.current !== null) clearTimeout(timer.current);
      setCopied(which);
      timer.current = setTimeout(() => setCopied(null), COPIED_MS);
    });
  };

  // Always there, empty until its line is copied: a live region that appears with its text is often not read aloud.
  const status = (which: Which) => (
    <span role="status" className="text-xs text-muted-foreground">{copied === which ? t("shell.settings.assistantsCopied") : ""}</span>
  );

  const runLine = (which: "claude" | "codex", line: string, label: string) => (
    <div className="flex min-w-0 flex-col gap-1">
      <code title={line} className="block min-w-0 truncate rounded bg-muted px-2 py-1 font-mono text-xs">{line}</code>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => copy(which)}>{label}</Button>
        {status(which)}
      </div>
    </div>
  );

  const market = PLUGIN.marketplace ?? "";
  const formA = view !== null && !view.copy_needed && market !== "";

  return (
    <section aria-labelledby="assistants-title" className="flex flex-col gap-3 border-t border-border/70 pt-4">
      <h3 id="assistants-title" className="text-sm font-medium">{t("shell.settings.assistantsTitle")}</h3>
      {view?.plugin_old === true && (
        <p role="status" className="flex items-start gap-2 border-l-2 border-[#314753] pl-2.5 text-sm text-[#1F3440]">
          <RefreshCwIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-[#314753]" />
          <span>{t("shell.settings.assistantsPluginOld", { plugin: PLUGIN.name })}</span>
        </p>
      )}
      <p className="text-sm text-muted-foreground">{t("shell.settings.assistantsText", { plugin: PLUGIN.name })}</p>
      {formA && (
        <div data-slot="cowork" className="flex flex-col gap-2">
          <h4 className="text-sm font-medium">{t("shell.settings.assistantsCowork")}</h4>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
            <li>{t("shell.settings.assistantsCoworkStep1")}</li>
            <li>
              <p>{t("shell.settings.assistantsCoworkStep2")}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <code className="rounded bg-muted px-2 py-1 font-mono text-xs">{market}</code>
                <Button variant="outline" size="sm" onClick={() => copy("marketplace")}>{t("shell.settings.assistantsCopy")}</Button>
                {status("marketplace")}
              </div>
            </li>
            <li>{t("shell.settings.assistantsCoworkStep3", { plugin: PLUGIN.name })}</li>
            <li>{t("shell.settings.assistantsCoworkStepSync")}</li>
            <li>{t("shell.settings.assistantsCoworkStep4")}</li>
          </ol>
        </div>
      )}
      {view !== null && view.copy_needed && (
        <div data-slot="claude-code" className="flex flex-col gap-2">
          <h4 className="text-sm font-medium">{t("shell.settings.assistantsClaudeCode")}</h4>
          <p className="text-sm">{t("shell.settings.assistantsRunLine")}</p>
          {runLine("claude", view.claude, t("shell.settings.assistantsCopyClaude"))}
          <p className="text-xs text-muted-foreground">{t("shell.settings.assistantsRestartClaudeCode")}</p>
        </div>
      )}
      {view !== null && (
        <div data-slot="codex" className="flex flex-col gap-2">
          <h4 className="text-sm font-medium">{t("shell.settings.assistantsCodex")}</h4>
          <p className="text-sm">{t("shell.settings.assistantsRunLine")}</p>
          {runLine("codex", view.codex, t("shell.settings.assistantsCopyCodex"))}
          <p className="text-xs text-muted-foreground">{t("shell.settings.assistantsRestartCodex")}</p>
        </div>
      )}
      <div>
        <button type="button" className="text-xs text-muted-foreground underline" onClick={onOpenHelp}>{t("shell.settings.assistantsHelp")}</button>
      </div>
    </section>
  );
}
