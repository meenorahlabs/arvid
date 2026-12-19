// Capture's part of the session strip's second line (the shell draws it while the meeting is busy): the credits line,
// the archive words, "Open folder". Outside a meeting the header row draws the same view (without the credits line).
import { useShell } from "@/shell/services";
import { BalanceLine, type BalanceFigures } from "@/modules/capture/views/balance";
import { useCaptureSession } from "../activity/useCaptureSession";

export type StripSync = "off" | "syncing" | "synced" | "partial";

export function StripPartView({ balance, onBuyPhotos, sync, onSyncSettings, onOpenFolder }: {
  balance: BalanceFigures | null;
  onBuyPhotos?: () => void;
  sync: StripSync | null;
  onSyncSettings: () => void;
  onOpenFolder: (() => void) | null;
}) {
  const { t } = useShell();
  if (balance === null && sync === null && onOpenFolder === null) return null;
  return (
    <>
      <BalanceLine balance={balance} onBuyPhotos={onBuyPhotos} className="" />
      {sync === "off" && (
        <button
          type="button"
          title={t("capture.footer.syncOffTitle")}
          aria-label={t("capture.footer.syncOffLabel")}
          onClick={onSyncSettings}
          className="rounded-md border border-amber-700/40 bg-amber-500/15 px-2 py-0.5 text-xs text-amber-700 transition-colors hover:border-amber-700"
        >
          {t("capture.footer.syncOff")}
        </button>
      )}
      {(sync === "syncing" || sync === "synced" || sync === "partial") && (
        <span className="text-xs text-muted-foreground">
          {sync === "syncing" ? t("capture.footer.syncing") : sync === "synced" ? t("capture.footer.synced") : t("capture.footer.syncPartial")}
        </span>
      )}
      {onOpenFolder && (
        <button onClick={onOpenFolder} className="rounded-md border border-border/60 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
          {t("capture.footer.openFolder")}
        </button>
      )}
    </>
  );
}

/** Which archive words show. "off" is the latch for a 401/403/503 that killed sync for this run. It is deliberately NOT
 *  gated on folderName: the launch sweep can latch it seconds after start-up, before any meeting exists in this run,
 *  which is how a two-day upload outage once went unnoticed. It cannot fire from being unconfigured (no setup, no run,
 *  so the status stays "idle"). It is a button, because the cause is nearly always the credentials behind Settings. */
export function stripSync(syncStatus: string, folderName: string | null): StripSync | null {
  if (syncStatus === "off") return "off";
  if (folderName !== null && syncStatus !== "idle") return syncStatus as StripSync;
  return null;
}

export function CaptureStripPart() {
  const { inSession, accountBalance, buyPhotos, syncStatus, folderName, openSettings, startedAt, transcriptPath, openFolder } = useCaptureSession();
  if (!inSession) return null;
  const sync = stripSync(syncStatus, folderName);
  return (
    <StripPartView
      balance={accountBalance}
      onBuyPhotos={buyPhotos}
      sync={sync}
      onSyncSettings={openSettings}
      onOpenFolder={startedAt != null && transcriptPath ? openFolder : null}
    />
  );
}
