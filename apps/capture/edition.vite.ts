// The open build's edition: which meetings folder a build's web code writes to.
// Only vite.open.config.ts and the open tests use it.
export function meetingsRootFor(edition: string | undefined): string {
  if (edition === undefined || edition === "") return "Arvid";
  if (edition === "staging") return "Arvid Staging";
  throw new Error("ARVID_EDITION must be unset, empty or staging");
}

// The same edition's plugin: the page Arvid opens to explain it, the name it gives it and the marketplace name (the
// release's owner and the edition's repository; empty when no owner is set).
export function pluginFor(
  edition: string | undefined,
  owner: string | undefined,
): { page: string; name: string; marketplace: string } {
  if (edition === undefined || edition === "") {
    return { page: "https://arvid.help/plugin", name: "Arvid", marketplace: owner ? `${owner}/arvid-plugin` : "" };
  }
  if (edition === "staging") {
    return {
      page: "https://staging.arvid.help/plugin",
      name: "Arvid Staging",
      marketplace: owner ? `${owner}/arvid-plugin-staging` : "",
    };
  }
  throw new Error("ARVID_EDITION must be unset, empty or staging");
}
