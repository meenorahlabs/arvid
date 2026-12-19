// Capture's part of Settings, in Meetings: no title of its own, one switch, "Open the transcript when a meeting starts".
// Settings mounts a module's section only while it is open, so the first read is the read when Settings opens; each
// flip is stored at once. A failed write still moves the switch.
import { useState } from "react";
import { useShell } from "@/shell/services";
import { readTranscriptStart, writeTranscriptStart } from "../lib/transcriptStart";

export function CaptureSettingsSection() {
  const { t } = useShell();
  const [on, setOn] = useState(() => readTranscriptStart());
  const flip = () => { const next = !on; setOn(next); writeTranscriptStart(next); };
  return (
    <div className="space-y-2 border-t border-border/70 pt-4">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={t("capture.settings.transcriptOpen")}
        onClick={flip}
        className="flex w-full items-center justify-between gap-3 rounded-lg text-left text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span>{t("capture.settings.transcriptOpen")}</span>
        <span aria-hidden="true" className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-foreground" : "bg-muted"}`}>
          <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-background transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
        </span>
      </button>
    </div>
  );
}
