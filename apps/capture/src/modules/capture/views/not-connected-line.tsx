// The meeting screen's line for a Start refused because this computer is not connected to the Arvid account, with the
// shell's own connect behind a button (useShell().account), so nobody has to find Connect in Settings. Rust's refusal
// keeps its text in the trace; the screen says it in plain words. Once a computer that had no key is connected, the
// line says so and Start is the next step. A 401 (the key no longer works) keeps its line, and Connect replaces the key.
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { useShell } from "@/shell/services";

export function NotConnectedLine({ kind, error }: { kind: "not" | "noLonger"; error: string }) {
  const { t, account } = useShell();
  // "Connected" only after this line has seen the computer not connected (or connecting): a status that still said
  // connected when Rust refused is stale, and the line keeps its Connect.
  const sawNot = useRef(false);
  if (account.state !== "connected") sawNot.current = true;
  if (kind === "not" && account.state === "connected" && sawNot.current) {
    return <p className="pt-2 font-mono text-xs text-muted-foreground">{t("capture.start.connectedNow")}</p>;
  }
  const connecting = account.state === "connecting";
  return (
    <p className="pt-2 font-mono text-xs text-destructive">
      {kind === "not" ? t("capture.start.notConnected") : error}{" "}
      {account.state !== "none" && (
        <Button type="button" variant="link" size="xs" className="h-auto p-0 font-mono text-xs" disabled={connecting} onClick={account.connect}>
          {connecting ? t("capture.start.connecting") : t("capture.start.connect")}
        </Button>
      )}
    </p>
  );
}
