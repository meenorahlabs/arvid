// Keeping the meetings index fresh: the webview's half. The shell asks Rust for
// one fresh scan each time a meeting ends (the bus's current meeting goes from
// a meeting to none) and each time an import finishes a folder. No timer, no
// Tauri here: the caller passes `scan`, and Rust decides whether it runs.
import type { MeetingService } from "./contract";

export const FRESH_SCAN_COMMAND = "index_fresh_scan";

/** Calls `scan()` on each change from a meeting to none and on each
 *  `folderComplete`. Reads `getCurrent()` first (no replay). Returns one
 *  function that stops both. */
export function watchMeetingEnds(meeting: MeetingService, scan: () => void): () => void {
  let live = meeting.getCurrent() !== null;
  const offCurrent = meeting.subscribeCurrent((ref) => {
    const wasLive = live;
    live = ref !== null;
    if (wasLive && !live) scan();
  });
  const offFolder = meeting.subscribeFolderComplete(() => scan());
  return () => {
    offCurrent();
    offFolder();
  };
}
