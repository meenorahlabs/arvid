// Settings → Meetings: the detection part, its switch, while it is on the choice of which apps ask (Every app or
// Only calls), and the apps the person muted. Drawn only where this computer has detection (SettingsModal).
import { useId } from "react";
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import { Toggle } from "./Toggle";
import type { DetectSettingsView, DetectSwitches } from "./useDetectSettings";

export function DetectRow({ view, t, onDetect, onUnmute }: {
  view: DetectSettingsView;
  t: Translate;
  onDetect: (patch: Partial<DetectSwitches>) => void;
  onUnmute: (key: string) => void;
}) {
  const askId = useId();
  const name = `${askId}-ask`;
  return (
    <div className="space-y-2 border-t border-border/70 pt-4">
      <Toggle label={t("shell.settings.detectEnabled")} checked={view.enabled} onChange={(v) => onDetect({ enabled: v })} />
      {view.enabled && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span id={askId}>{t("shell.settings.detectAskFor")}</span>
          <div role="radiogroup" aria-labelledby={askId} className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <label className="flex items-center gap-1.5">
              <input type="radio" className="accent-foreground" name={name} checked={view.askOtherApps} onChange={() => onDetect({ askOtherApps: true })} />
              <span>{t("shell.settings.detectEveryApp")}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" className="accent-foreground" name={name} checked={!view.askOtherApps} onChange={() => onDetect({ askOtherApps: false })} />
              <span>{t("shell.settings.detectOnlyCalls")}</span>
            </label>
          </div>
        </div>
      )}
      {view.muted.length > 0 && (
        <div className="space-y-1 pt-1">
          <p className="text-xs text-muted-foreground">{t("shell.settings.detectMuted")}</p>
          <ul className="space-y-1">
            {view.muted.map((m) => (
              <li key={m.key} className="flex items-center justify-between text-sm">
                <span>{m.name}</span>
                <Button variant="ghost" size="sm" onClick={() => onUnmute(m.key)}>{t("shell.settings.detectAskAgain")}</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
