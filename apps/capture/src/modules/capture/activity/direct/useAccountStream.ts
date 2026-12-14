// The open build's caption stream: `useEventStream`'s shape, answered by one of
// two pieces by the current meeting's mode (the holder in accountMeeting.ts).
//
//   cloud    the local bus (useLocalStream), as before;
//   account  the core's stream on `<server>/api/events/<id>/stream?access=<token>`.
//            The address is the holder's: `CaptureSession` builds its own from
//            the Settings fields, which are empty in the open build, so the
//            url argument is ignored, as useLocalStream ignores it.
//
// Both hooks run on every render (the rule of hooks); only the mode's is
// returned, so nothing subscribes to the other. In account mode the hook also
// notes every frame's id in the holder (see noteFrameId). The core stream traces no address.
import { useEffect, useSyncExternalStore } from "react";
import { useEventStream as useCoreStream, type EventStream } from "@arvid/core/hooks/useEventStream";
import { accountStreamUrl, getSnapshot, noteFrameId, subscribe } from "./accountMeeting";
import { useLocalStream } from "./useLocalStream";

export function useAccountStream(
  _sseUrl: string | null,
  enabled: boolean,
  onTrace?: (type: string, data?: unknown) => void,
): EventStream {
  const meeting = useSyncExternalStore(subscribe, getSnapshot);
  const account = meeting.mode === "account";
  const local = useLocalStream(null, enabled && !account, onTrace);
  const core = useCoreStream(account && enabled ? accountStreamUrl(meeting) : null, enabled && account, onTrace);
  // One subscriber of its own sees every frame once and keeps the ids for "saved" (useAccountFolder). It reads
  // the frame's type only to know whether it is `event_end`; the frame goes on to the others unchanged.
  useEffect(() => {
    if (!account) return;
    return core.subscribe((e) => {
      let isEnd = false;
      try { isEnd = (JSON.parse(e.data) as { type?: unknown } | null)?.type === "event_end"; } catch { /* not a frame */ }
      noteFrameId(e.lastEventId, isEnd);
    });
  }, [account, core]);
  return account ? core : local;
}
