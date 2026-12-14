// src/modules/capture/views/countdown-modal.tsx
// Shown when the server warns it is about to auto-end this meeting (idle or
// max-duration). Counts down locally; "Keep going" calls back to keep the
// meeting alive (server grants another full window). Pure display — actions
// handed in from App.tsx. If the countdown reaches zero the server ends the
// event and the normal event-end lifecycle (recap) clears this modal.

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useShell, type MessageKey } from "@/shell/services";

function formatMMSS(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, "0")}`;
}

const REASON_TEXT: Record<"idle" | "max_duration", MessageKey> = {
  idle: "capture.countdown.reasonIdle",
  max_duration: "capture.countdown.reasonMaxDuration",
};

export function CountdownModal({
  reason,
  secondsRemaining,
  onContinue,
  onDismiss,
}: {
  reason: "idle" | "max_duration";
  secondsRemaining: number;
  onContinue: () => void;
  onDismiss: () => void;
}) {
  const { t } = useShell();
  const [remaining, setRemaining] = useState(secondsRemaining);

  // Re-sync when the server sends a fresh warning (e.g. a new countdown).
  useEffect(() => {
    setRemaining(secondsRemaining);
  }, [secondsRemaining]);

  useEffect(() => {
    const id = setInterval(() => {
      setRemaining((r) => (r <= 0 ? 0 : r - 1));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div
      role="presentation"
      onClick={onDismiss}
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("capture.countdown.title")}
        onClick={(e) => e.stopPropagation()}
        className="mx-4 w-full max-w-md space-y-5 rounded-xl border border-border/70 bg-background p-6 shadow-xl"
      >
        <div className="space-y-1">
          <h2 className="text-base font-medium text-foreground">
            {t("capture.countdown.title")}
          </h2>
          <p className="text-sm text-muted-foreground">{t(REASON_TEXT[reason])}</p>
        </div>

        <p className="text-center font-mono text-3xl tabular-nums text-foreground">
          {formatMMSS(remaining)}
        </p>
        <p className="text-center text-xs text-muted-foreground">
          {t("capture.countdown.hint")}
        </p>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            {t("capture.countdown.dismiss")}
          </Button>
          <Button variant="default" size="sm" onClick={onContinue}>
            {t("capture.countdown.keepGoing")}
          </Button>
        </div>
      </div>
    </div>
  );
}
