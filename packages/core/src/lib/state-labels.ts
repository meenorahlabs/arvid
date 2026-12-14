import type { ConnectionState } from "@arvid/core/hooks/useRelayConnection";

/** Short label for the LiveIndicator / status pill. */
export const STATE_LABEL: Record<ConnectionState, string> = {
  disconnected: "Idle",
  connecting: "Conn…",
  live: "Live",
  reconnecting: "Reconn…",
  interrupted: "Lost",
};

/** Primary-action button label per state. */
export const PRIMARY_LABEL: Record<ConnectionState, string> = {
  disconnected: "Start",
  connecting: "Cancel",
  live: "Stop",
  reconnecting: "Stop",
  interrupted: "End",
};
