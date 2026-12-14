// The "Calendar" section of Settings (MEE-275, D6): one row per provider Rust
// lists (label, status, the button that state allows), then the two switches
// once anything is connected. Props-only (shell rule 1); the strings never
// name a provider — `{provider}` is the row's label from Rust.
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import { Toggle } from "../settings/Toggle";
import type { CalendarSwitches, CalendarView, ProviderView } from "./useCalendar";

export function CalendarSection({ view, t, onConnect, onCancel, onDisconnect, onChange }: {
  view: CalendarView; t: Translate;
  onConnect: (provider: string) => void; onCancel: (provider: string) => void; onDisconnect: (provider: string) => void;
  onChange: (patch: Partial<CalendarSwitches>) => void;
}) {
  const anyConnected = view.providers.some((p) => p.status === "connected");
  return (
    <div className="space-y-2 border-t border-border/70 pt-4">
      <p className="font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-muted-foreground">{t("shell.settings.calendarTitle")}</p>
      {!view.supported ? (
        <p className="text-xs text-muted-foreground">{t("shell.settings.calendarUnsupported")}</p>
      ) : (
        <>
          {view.providers.map((row) => (
            <ProviderRow key={row.provider} row={row} t={t} onConnect={() => onConnect(row.provider)} onCancel={() => onCancel(row.provider)} onDisconnect={() => onDisconnect(row.provider)} />
          ))}
          {anyConnected && (
            <>
              <Toggle label={t("shell.settings.calendarPrompt")} checked={view.promptEnabled} onChange={(v) => onChange({ promptEnabled: v })} />
              <Toggle label={t("shell.settings.calendarAttendees")} checked={view.attachAttendees} onChange={(v) => onChange({ attachAttendees: v })} />
            </>
          )}
        </>
      )}
    </div>
  );
}

function ProviderRow({ row, t, onConnect, onCancel, onDisconnect }: { row: ProviderView; t: Translate; onConnect: () => void; onCancel: () => void; onDisconnect: () => void }) {
  const p = { provider: row.label };
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium text-foreground">{row.label}</p>
      {!row.configured || row.status === "unavailable" ? (
        <p className="text-xs text-muted-foreground">{t("shell.settings.calendarNoClient")}</p>
      ) : row.status === "disconnected" ? (
        <Button variant="outline" size="sm" onClick={onConnect}>{t("shell.settings.calendarConnect", p)}</Button>
      ) : row.status === "connecting" ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">{t("shell.settings.calendarConnecting", p)}</span>
          <Button variant="ghost" size="sm" onClick={onCancel}>{t("shell.settings.calendarCancel")}</Button>
        </div>
      ) : row.status === "needsReconnect" ? (
        <>
          <p className="text-xs text-amber-700">{t("shell.settings.calendarNeedsReconnect", { reason: row.reason ?? "" })}</p>
          <Button variant="outline" size="sm" onClick={onConnect}>{t("shell.settings.calendarReconnect")}</Button>
        </>
      ) : (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span>{t("shell.settings.calendarConnected", { account: row.account ?? "" })}</span>
          <Button variant="ghost" size="sm" onClick={onDisconnect}>{t("shell.settings.calendarDisconnect")}</Button>
        </div>
      )}
      {row.lastError && (row.status === "connected" || row.status === "disconnected") && (
        <p className="text-xs text-amber-700">{t("shell.settings.calendarLastError")}</p>
      )}
    </div>
  );
}
