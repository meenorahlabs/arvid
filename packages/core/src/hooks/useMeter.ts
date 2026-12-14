import { useEffect, useRef } from "react";

/**
 * Subscribes to the {type:"meter", peak} message that pcm-worklet posts via
 * the AudioWorkletNode's default port. Returns a ref whose `.current` is the
 * latest peak (0..1).
 *
 * Updates happen out-of-band — no React state churn. Components animate
 * the bar with `requestAnimationFrame` pulling from `peakRef.current`.
 */
export function useMeter(node: AudioWorkletNode | null) {
  const peakRef = useRef(0);

  useEffect(() => {
    if (!node) {
      peakRef.current = 0;
      return;
    }
    const handler = (e: MessageEvent) => {
      const msg = e.data;
      if (msg && msg.type === "meter" && typeof msg.peak === "number") {
        peakRef.current = msg.peak;
      }
    };
    node.port.addEventListener("message", handler);
    // `addEventListener` flavor needs explicit `.start()` — onmessage doesn't.
    node.port.start();
    return () => {
      node.port.removeEventListener("message", handler);
      peakRef.current = 0;
    };
  }, [node]);

  return peakRef;
}
