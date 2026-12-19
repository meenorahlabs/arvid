// The open build's twin of syncSeam.ts: meetings go to the company's Blob container (`useStorageSync`, with Rust
// doing the uploads). The names are the ones the full twin exports. The sync latch lives in Rust here, so
// `resetSyncLatch` and `syncDisabled` stay no-ops. Each storage pass that ends is told to the meeting bus, so a
// meeting's open page asks again who sees it.
import { useShell } from "@/shell/services";
import { useTeamView } from "@/lib/teamView";
import { useStorageSync, type MeetingSync, type UseMeetingSyncOpts } from "../hooks/useStorageSync";
import { useTeamFetch } from "../hooks/useTeamFetch";

export type { MeetingSync, SyncStatus } from "../hooks/useStorageSync";

export function useMeetingSync(opts: UseMeetingSyncOpts): MeetingSync {
  const { meeting } = useShell();
  const team = useTeamFetch(useTeamView());
  return useStorageSync({ ...opts, onPassEnded: () => meeting.passEnded(), afterLaunchSweep: team.atStart });
}

export function resetSyncLatch(): void {}

export function syncDisabled(): boolean {
  return false;
}
