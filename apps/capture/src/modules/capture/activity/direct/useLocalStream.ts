// `useEventStream`'s shape over the local bus. It keys on the `enabled` flag
// and never on a URL: with no gateway the url helper gives null, and a hook
// that waited for one would show no captions. The url argument is accepted so
// the session calls this exactly as it calls the relay's, and ignored.
//
// While `enabled` is false it delivers nothing, replay included, as a closed
// EventSource does: the session closes the stream on event_end, and the
// captions re-subscribe then; a replay would add the summary twice.
import { useMemo, useRef } from "react";
import type { CaptionHandler, EventStream } from "@arvid/core/hooks/useEventStream";
import { sessionBus, type LocalBus } from "./localBus";

export function useLocalStream(
  _sseUrl: string | null,
  enabled: boolean,
  _onTrace?: (type: string, data?: unknown) => void,
  bus: LocalBus = sessionBus,
): EventStream {
  const busRef = useRef(bus);
  busRef.current = bus;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  // The check is at delivery, which covers the replay of a late subscribe and
  // a live frame to a subscriber still attached when the stream closes.
  const subscribe = useRef((handler: CaptionHandler) =>
    busRef.current.subscribe((data) => {
      if (enabledRef.current) handler(new MessageEvent("caption", { data }));
    })).current;
  // Referentially stable: the consumers list the whole object in their effect
  // deps, so identity may change only with `connected`.
  return useMemo(() => ({ subscribe, connected: enabled }), [subscribe, enabled]);
}
