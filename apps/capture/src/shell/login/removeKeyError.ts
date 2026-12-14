// Reads the form Rust answers when a Disconnect could not remove the account's key from the Keychain:
// `keychain-remove:<refused|other>:<code>:<service>` or `keychain-remove:none`. Strict on purpose: the
// service ends up in a Terminal line the person copies, so only the characters a service name has are
// accepted. Anything else is not this form and is shown as Rust's sentence. Imports nothing.
export type RemoveKeyError = { kind: "refused" | "other"; code: string; service: string } | { kind: "none" };

const FORM = /^keychain-remove:(refused|other):(-?[0-9]{1,10}):([A-Za-z0-9._-]{1,200})$/;

export function readRemoveKeyError(error: string): RemoveKeyError | null {
  if (error === "keychain-remove:none") return { kind: "none" };
  const m = FORM.exec(error);
  if (!m) return null;
  return { kind: m[1] as "refused" | "other", code: m[2], service: m[3] };
}
