// The live meeting's stamp: Rust's answer (this computer, the signed-in owner, what makes each output) read once per
// Start and kept through the meeting, the drain and the after-end amend, so a sign-in change mid-meeting never changes
// whose meeting it is. A read that answers after a newer Start is dropped.
import { useEffect, useState } from "react";
import { readStampSource, type StampSource } from "@/lib/meetingStamp";

const NONE: StampSource = {};

export function useMeetingStamp(
  startedAt: Date | null,
  read: () => Promise<StampSource> = readStampSource,
): StampSource {
  const [held, setHeld] = useState<{ start: number; stamp: StampSource } | null>(null);
  const start = startedAt ? startedAt.getTime() : null;
  useEffect(() => {
    if (start === null) return;
    let current = true;
    void read().then((stamp) => { if (current) setHeld({ start, stamp }); });
    return () => { current = false; };
    // `read` is a stable seam; the read is keyed on the Start alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);
  if (start === null) return held ? held.stamp : NONE;
  return held && held.start === start ? held.stamp : NONE;
}
