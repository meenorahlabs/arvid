// The setup import in the Account row (Direct mode): pick the company's setup
// files, have Rust check them, show where the meetings would go, and save only
// after Continue. Props-only (shell rule 1). Files are read here; Rust never
// sees a path. A refusal is one line in the row, exactly as Rust words it.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { MessageKey, Translate } from "../i18n";
import type { SetupDestination, SetupFile, SetupPreview } from "./useLogin";
import { shortSiteName } from "./siteName";

export function regionName(region: string | null): string {
  return region === "swedencentral" ? "Sweden Central" : region === "eu" ? "the EU" : region ?? "";
}

const KEYS: Record<"Confirm" | "Destination", Record<"azure" | "google" | "arvid", MessageKey>> = {
  Confirm: { azure: "shell.settings.loginSetupConfirmAzure", google: "shell.settings.loginSetupConfirmGoogle", arvid: "shell.settings.loginSetupConfirmArvid" },
  Destination: { azure: "shell.settings.loginSetupDestinationAzure", google: "shell.settings.loginSetupDestinationGoogle", arvid: "shell.settings.loginSetupDestinationArvid" },
};

export function destinationText(t: Translate, d: SetupDestination, key: "Confirm" | "Destination", site?: string | null): string {
  const directory = d.domain && d.tenantId ? `${d.domain} (${d.tenantId})` : d.domain ?? d.tenantId ?? "";
  if (d.vendor === "arvid") {
    if (key === "Confirm") return t(KEYS.Confirm.arvid);
    const name = shortSiteName(site);
    return name ? t(KEYS.Destination.arvid, { host: name }) : t("shell.settings.loginSetupDestinationArvidPlain");
  }
  return d.vendor === "azure"
    ? t(KEYS[key].azure, { host: d.host ?? "", region: regionName(d.region), directory })
    : t(KEYS[key].google, { project: d.project ?? "", region: regionName(d.region), domain: d.domain ?? "" });
}

/** The line under a destination that says where meetings are stored; nothing when ai.json names no storage. */
export function StorageLine({ t, dest, className = "text-xs text-muted-foreground" }: { t: Translate; dest: SetupDestination; className?: string }) {
  return dest.storage ? <p className={className}>{t("shell.settings.loginSetupStorage", { account: dest.storage.account, container: dest.storage.container })}</p> : null;
}

// Rust caps a setup file at 64 KiB. One byte more reaches it, so it words the refusal; a huge file never leaves disk whole.
const READ_LIMIT = 64 * 1024 + 1;

type Step = { kind: "idle" } | { kind: "checking" } | { kind: "saving" } | { kind: "confirm"; files: SetupFile[]; preview: SetupPreview };

export function SetupImport({ t, variant, onCheck, onSave }: {
  t: Translate; variant: "button" | "link";
  onCheck?: (files: SetupFile[]) => Promise<SetupPreview>; onSave?: (files: SetupFile[]) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirming = step.kind === "confirm";
  useEffect(() => { if (confirming) cancel.current?.focus(); }, [confirming]);
  if (!onCheck || !onSave) return null;

  const pick = async (list: FileList | null) => {
    const picked = list ? Array.from(list) : [];
    if (input.current) input.current.value = "";
    if (picked.length === 0) return;
    setError(null);
    setStep({ kind: "checking" });
    try {
      const files = await Promise.all(picked.map(async (f) => ({ name: f.name, text: await f.slice(0, READ_LIMIT).text() })));
      setStep({ kind: "confirm", files, preview: await onCheck(files) });
    } catch (e) {
      setStep({ kind: "idle" });
      setError(String(e instanceof Error ? e.message : e));
    }
  };
  const proceed = async (files: SetupFile[]) => {
    setError(null);
    setStep({ kind: "saving" });
    try { await onSave(files); } catch (e) { setError(String(e instanceof Error ? e.message : e)); }
    setStep({ kind: "idle" });
  };
  const label = t(variant === "link" ? "shell.settings.loginSetupImportOther" : "shell.settings.loginSetupImport");

  return (
    <div className="space-y-2">
      <input ref={input} type="file" multiple accept=".json,application/json" className="hidden" data-testid="setup-files"
        onChange={(e) => { void pick(e.target.files); }} />
      {step.kind === "confirm" ? (
        <div className="space-y-2">
          <p className="text-xs" aria-live="polite">{step.preview.site
            ? t("shell.settings.loginSetupConfirmArvidSite", { host: shortSiteName(step.preview.site) ?? "", site: shortSiteName(step.preview.site) ?? "" })
            : destinationText(t, step.preview.destination, "Confirm")}</p>
          <StorageLine t={t} dest={step.preview.destination} className="text-xs" />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => { void proceed(step.files); }}>{t("shell.settings.loginSetupContinue")}</Button>
            <Button ref={cancel} variant="ghost" size="sm" onClick={() => setStep({ kind: "idle" })}>{t("shell.settings.loginSetupCancel")}</Button>
          </div>
        </div>
      ) : step.kind === "checking" || step.kind === "saving" ? (
        <p className="text-xs text-muted-foreground" aria-live="polite">{t(step.kind === "saving" ? "shell.settings.loginSetupSaving" : "shell.settings.loginSetupChecking")}</p>
      ) : variant === "link" ? (
        <button type="button" className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => input.current?.click()}>{label}</button>
      ) : (
        <Button variant="outline" size="sm" onClick={() => input.current?.click()}>{label}</Button>
      )}
      {error && <p className="text-xs text-amber-700" aria-live="polite">{error}</p>}
    </div>
  );
}
