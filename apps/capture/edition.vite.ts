// The open build's edition: which meetings folder a build's web code writes to.
// Only vite.open.config.ts and the open tests use it.
export function meetingsRootFor(edition: string | undefined): string {
  if (edition === undefined || edition === "") return "Arvid";
  if (edition === "staging") return "Arvid Staging";
  throw new Error("ARVID_EDITION must be unset, empty or staging");
}

// The same edition's plugin: the page Arvid opens to explain it and the name it gives it.
export function pluginFor(edition: string | undefined): { page: string; name: string } {
  if (edition === undefined || edition === "") return { page: "https://arvid.help/plugin", name: "Arvid" };
  if (edition === "staging") return { page: "https://staging.arvid.help/plugin", name: "Arvid Staging" };
  throw new Error("ARVID_EDITION must be unset, empty or staging");
}
