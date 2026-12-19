// The person's choice "Open the transcript when a meeting starts", kept on this computer under Capture's own key.
// On unless turned off: only a stored "0" is off, so nothing stored, "1", any other text or storage that cannot be
// read is on. Reading writes nothing; a write the storage refuses is ignored (the choice still holds for this run).
export const TRANSCRIPT_START_KEY = "arvid-capture.transcriptOpen";

export function readTranscriptStart(): boolean {
  try { return localStorage.getItem(TRANSCRIPT_START_KEY) !== "0"; } catch { return true; }
}

export function writeTranscriptStart(on: boolean): void {
  try { localStorage.setItem(TRANSCRIPT_START_KEY, on ? "1" : "0"); } catch { /* the choice still holds for this run */ }
}
