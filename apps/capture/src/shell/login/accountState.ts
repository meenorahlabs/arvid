// Whether this computer is connected to the Arvid account, in one word, from useArvidConnect's handle. A website setup
// is the one where Rust's ConnectView names a site; a key file, an own cloud and the team build are `none`.
import type { AccountConnectState } from "../contract";
import type { ArvidConnect } from "./useArvidConnect";

export function accountConnectState(c: Pick<ArvidConnect, "view" | "connecting"> | null | undefined): AccountConnectState {
  if (!c?.view?.site) return "none";
  if (c.connecting || c.view.connecting) return "connecting";
  return c.view.connected ? "connected" : "notConnected";
}
