// The "Team meetings" part of Settings: drawn only from what Rust answers (`useTeam`). Props-only (shell rule 1).
// Each state has its one action; the team file is read here (Rust never sees a path) and saved only after Continue.
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Translate } from "../i18n";
import { refusalText, sentenceOf } from "./refusal";
import { TeamLinkBox } from "./TeamLinkBox";
import type { Team, TeamPreview } from "./useTeam";

const pad = (n: number) => String(n).padStart(2, "0");
// Same `YYYY-MM-DD HH:MM` local form as the meetings module's indexTime (a shell file may not import a module).
const localTime = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

type Step = { kind: "idle" } | { kind: "busy" } | { kind: "confirm"; text: string; preview: TeamPreview; from: "file" | "link" };
type Dialog = { open: false } | { open: true; waiting: number | null };

export function TeamSection({ t, team }: { t: Translate; team: Team }) {
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [refusal, setRefusal] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>({ open: false });
  const [copied, setCopied] = useState(false);
  const view = team.view;
  if (view === null || view.state === "off") return null;

  const fail = (e: unknown) => setRefusal(refusalText(t, sentenceOf(e)));
  const pick = async (file: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!file) return;
    setRefusal(null);
    setStep({ kind: "busy" });
    try {
      // Rust refuses a team file over 64 KiB; one byte more reaches it, so it words the refusal.
      const text = await file.slice(0, 64 * 1024 + 1).text();
      setStep({ kind: "confirm", text, preview: await team.check(text), from: "file" });
    } catch (e) {
      setStep({ kind: "idle" });
      fail(e);
    }
  };
  const proceed = async (text: string) => {
    setRefusal(null);
    setStep({ kind: "busy" });
    try { await team.save(text); } catch (e) { fail(e); }
    setStep({ kind: "idle" });
  };
  const copyLink = async () => {
    setRefusal(null);
    setCopied(false);
    try { setCopied(await team.copyLink()); } catch (e) { fail(e); }
  };
  const signIn = async () => {
    setRefusal(null);
    setCopied(false);
    try { await team.signIn(); } catch (e) { fail(e); }
  };
  const disconnect = async (anyway: boolean) => {
    setRefusal(null);
    try {
      const r = await team.disconnect(anyway);
      setDialog(r.done ? { open: false } : { open: true, waiting: r.waiting });
    } catch (e) {
      fail(e);
    }
  };

  const problem = view.problem ? <p className="text-xs text-amber-700" aria-live="polite">{refusalText(t, view.problem)}</p> : null;
  const refused = refusal ? <p className="text-xs text-amber-700" aria-live="polite">{refusal}</p> : null;
  const disconnectButton = view.canDisconnect ? (
    <Button variant="ghost" size="sm" onClick={() => { setCopied(false); setDialog({ open: true, waiting: null }); }}>{t("shell.team.disconnect")}</Button>
  ) : null;
  const confirming = step.kind === "confirm";
  const area = team.area;
  const keptLines = view.state === "connected" || (view.state === "lost" && view.line !== "accessEnded");

  return (
    <div className="space-y-2 border-t border-border/70 pt-4">
      <input ref={input} type="file" accept=".json,application/json" className="hidden" data-testid="team-file"
        onChange={(e) => { void pick(e.target.files?.[0]); }} />
      {view.action === "connect" && <p className="text-xs text-muted-foreground">{t("shell.team.intro")}</p>}
      {view.line && <p className="text-xs text-amber-700">{t(`shell.team.${view.line}` as const)}</p>}
      {view.line === "accessEnded" && area !== null && <p className="text-xs text-muted-foreground">{t("shell.team.areaGone")}</p>}
      {view.action === "connect" && !confirming && problem}
      {step.kind === "confirm" ? (
        <div className="space-y-2">
          <p className="text-sm" aria-live="polite">
            {t(
              step.from === "link"
                ? step.preview.newMeetings === "team" ? "shell.team.confirmTeamLink" : "shell.team.confirmPrivateLink"
                : step.preview.newMeetings === "team" ? "shell.team.confirmTeam" : "shell.team.confirmPrivate",
              { storage: step.preview.storage },
            )}
          </p>
          {step.preview.otherDirectory && <p className="text-xs text-amber-700">{t("shell.team.otherDirectory")}</p>}
          <div className="flex gap-2">
            <Button size="sm" onClick={() => { void proceed(step.text); }}>{t("shell.team.continue")}</Button>
            <Button variant="ghost" size="sm" onClick={() => setStep({ kind: "idle" })}>{t("shell.team.cancel")}</Button>
          </div>
        </div>
      ) : view.action === "signingIn" ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">{t("shell.team.waiting")}</span>
          <Button variant="ghost" size="sm" onClick={team.cancel}>{t("shell.team.cancel")}</Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          {view.state === "connected" && <span>{t("shell.team.connected", { account: view.account ?? "", storage: view.storage ?? "" })}</span>}
          <div className="flex flex-wrap items-center gap-2">
            {view.action === "connect" && (
              <Button variant="outline" size="sm" disabled={step.kind === "busy"} onClick={() => input.current?.click()}>{t("shell.team.connect")}</Button>
            )}
            {view.action === "signIn" && (
              <Button variant="outline" size="sm" onClick={() => { void signIn(); }}>{t("shell.team.signIn")}</Button>
            )}
            {view.state === "connected" && (
              <Button variant="ghost" size="sm" onClick={() => { void copyLink(); }}>{t("shell.team.copyLink")}</Button>
            )}
            {disconnectButton}
          </div>
        </div>
      )}
      {copied && view.state === "connected" && <p className="text-xs text-muted-foreground" aria-live="polite">{t("shell.team.linkCopied")}</p>}
      <TeamLinkBox t={t} team={team} idle={step.kind === "idle"} offered={view.action === "connect" && !confirming}
        onBusy={() => { setRefusal(null); setStep({ kind: "busy" }); }}
        onRead={(read) => setStep({ kind: "confirm", text: read.text, preview: read.preview, from: "link" })}
        onRefused={(e) => { setStep({ kind: "idle" }); fail(e); }} />
      {keptLines && area !== null && (
        <>
          {area.indexOff
            ? <p className="text-xs text-muted-foreground">{t("shell.team.indexOff")}</p>
            : area.fetchedAt !== null && <p className="text-xs text-muted-foreground">{t("shell.team.fetchedAt", { time: localTime(area.fetchedAt) })}</p>}
          {area.full && <p className="text-xs text-muted-foreground">{t("shell.team.notAllFit")}</p>}
        </>
      )}
      {view.action !== "connect" && !confirming && problem}
      {refused}
      {dialog.open && (
        <div role="group" className="space-y-2 rounded-lg border border-border bg-secondary p-3">
          {dialog.waiting !== null && (
            <p className="text-xs">{dialog.waiting === 1 ? t("shell.team.disconnectWaitingOne") : t("shell.team.disconnectWaiting", { count: dialog.waiting })}</p>
          )}
          <p className="text-xs">{t("shell.team.disconnectStays")}</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => { void disconnect(dialog.waiting !== null); }}>
              {t(dialog.waiting !== null ? "shell.team.disconnectAnyway" : "shell.team.disconnectConfirm")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDialog({ open: false })}>{t("shell.team.cancel")}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
