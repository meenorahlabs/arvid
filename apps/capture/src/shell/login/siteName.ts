// The name the app shows for an Arvid account: its site's short name, the last two labels of the host
// ("app.staging.arvid.help" → "arvid.help"). Pure, never throws; nothing left means no name.
export function shortSiteName(site: string | null | undefined): string | null {
  if (typeof site !== "string") return null;
  const host = site
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .replace(/:\d*$/, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (host === "") return null;
  return host.split(".").filter((label) => label !== "").slice(-2).join(".") || null;
}
