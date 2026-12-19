// The transcript sheet's state, held by Capture's Activity so that going to Home and back keeps it: open, closed or as
// the Settings choice (`open: null`: the person has not opened or closed it in this meeting), and the width the person
// dragged in this meeting. Every meeting starts from the choice "Open the transcript when a meeting starts" with no
// width. The choice is read when the Activity mounts, in the render in which a meeting goes live, and at Clear; nothing
// is stored here.
import { useCallback, useEffect, useState } from "react";
import { readTranscriptStart } from "@/modules/capture/lib/transcriptStart";

export interface SheetState { open: boolean | null; width: number | null }

const startState = (): SheetState => ({ open: readTranscriptStart() ? null : false, width: null });

export function useSheetState(wentLive: boolean, clearNonce: number) {
  const [sheet, setSheet] = useState<SheetState>(startState);
  // Adjusting state while rendering: the render that carries the new `wentLive` already holds the start state read now.
  const [lastLive, setLastLive] = useState(wentLive);
  if (wentLive !== lastLive) {
    setLastLive(wentLive);
    if (wentLive) setSheet(startState());
  }
  useEffect(() => { setSheet(startState()); }, [clearNonce]);
  const setSheetOpen = useCallback((open: boolean) => setSheet((s) => ({ ...s, open })), []);
  const setSheetWidth = useCallback((width: number | null) => setSheet((s) => ({ ...s, width })), []);
  return { sheet, setSheetOpen, setSheetWidth };
}
