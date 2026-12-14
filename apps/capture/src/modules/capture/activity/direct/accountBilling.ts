// "Buy more photos": opens the Arvid account's Billing page in the browser.
// The site is the one Settings' Connect card shows, read once from Rust's
// `arvid_connect_status_get` (a bare host; http only for localhost, as the
// own-cloud link). No site, a refused read or a refused open: nothing opens
// and nothing throws. Nothing is traced, and no address is kept.
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

export function billingUrl(site: string | null | undefined): string | null {
  const host = site?.replace(/\/+$/, "");
  if (!host) return null;
  return `${/^localhost(:\d+)?$/.test(host) ? "http" : "https"}://${host}/account/billing`;
}

export interface BillingDeps {
  invoke: (cmd: string) => Promise<unknown>;
  openUrl: (url: string) => Promise<void>;
}

export async function openAccountBilling(deps: BillingDeps = { invoke, openUrl }): Promise<void> {
  try {
    const status = await deps.invoke("arvid_connect_status_get");
    const site = typeof status === "object" && status !== null ? (status as { site?: unknown }).site : undefined;
    const url = typeof site === "string" ? billingUrl(site) : null;
    if (url) await deps.openUrl(url);
  } catch {
    // Quietly nothing: there is no Billing page to open.
  }
}
