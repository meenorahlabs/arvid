// The open build's twin of syncSeam.ts: meetings go to the company's Blob container (`useStorageSync`, with Rust
// doing the uploads). The names are the ones the full twin exports. The sync latch lives in Rust here, so
// `resetSyncLatch` and `syncDisabled` stay no-ops.
export { useStorageSync as useMeetingSync, type MeetingSync, type SyncStatus } from "../hooks/useStorageSync";

export function resetSyncLatch(): void {}

export function syncDisabled(): boolean {
  return false;
}
