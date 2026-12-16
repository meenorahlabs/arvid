// Home's checklist before the first meeting: shown only while the microphone is not allowed (not asked yet, blocked or
// restricted), so it goes once the microphone is there and comes back if the permission goes. Its rows: the microphone
// with Allow (the system's prompt) or Open System Settings, and call audio as one honest line, because macOS gives no
// way to read that permission: it is asked for in the first recorded online call. Nothing shows off macOS.
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import { usePermissions, type PermissionsDeps } from "./usePermissions";

export function Checklist({ t, deps }: { t: Translate; deps?: PermissionsDeps }) {
  const p = usePermissions(deps);
  const mic = p.microphone;
  if (mic !== "notAsked" && mic !== "denied" && mic !== "restricted") return null;
  const blocked = mic !== "notAsked";
  return (
    <section
      aria-label={t("shell.home.permissions.title")}
      data-slot="permissions"
      className="flex max-w-xl flex-col gap-4 rounded-xl border border-border/70 bg-card p-6 text-card-foreground shadow-xs"
    >
      <h3 className="font-display text-lg font-medium tracking-tight text-foreground">{t("shell.home.permissions.title")}</h3>
      <div data-row="microphone" className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{t("shell.home.permissions.mic")}</p>
          <p className="text-sm text-muted-foreground">{t(blocked ? "shell.home.permissions.micBlocked" : "shell.home.permissions.micAsk")}</p>
        </div>
        {blocked ? (
          <Button variant="outline" size="sm" onClick={p.openMicrophoneSettings}>{t("shell.home.permissions.openSettings")}</Button>
        ) : (
          <Button size="sm" disabled={p.asking} onClick={p.allowMicrophone}>{t("shell.home.permissions.micAllow")}</Button>
        )}
      </div>
      <div data-row="call-audio" className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{t("shell.home.permissions.call")}</p>
          <p className="text-sm text-muted-foreground">{t("shell.home.permissions.callText")}</p>
        </div>
        <Button variant="outline" size="sm" onClick={p.openCallAudioSettings}>{t("shell.home.permissions.openSettings")}</Button>
      </div>
    </section>
  );
}
