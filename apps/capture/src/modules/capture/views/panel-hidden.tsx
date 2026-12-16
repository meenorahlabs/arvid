// The meeting view's line while the person has the floating panel hidden: what happened, and the way back.
import { Button } from "@/components/ui/button";
import { useShell } from "@/shell/services";

/** The panel key the system refused: named, as the screenshot key's line is; the Hide button goes on working. */
export function PanelKeyRefusedLine({ shortcut }: { shortcut: string }) {
  const { t } = useShell();
  return <p role="status" className="px-6 pt-3 text-xs text-amber-700">{t("capture.panelHidden.refused", { key: shortcut })}</p>;
}

export function PanelHiddenLine({ onShow, shortcut = null }: { onShow: () => void; shortcut?: string | null }) {
  const { t } = useShell();
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 px-6 pt-3 text-sm">
      <span>{t("capture.panelHidden.line")}</span>
      <Button variant="outline" size="sm" onClick={onShow}>{t("capture.panelHidden.show")}</Button>
      {shortcut && <span className="text-xs text-muted-foreground">{t("capture.panelHidden.key", { key: shortcut })}</span>}
    </div>
  );
}
