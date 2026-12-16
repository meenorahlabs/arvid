// Arvid keeps no voice files: once a meeting is over and its transcript is saved, its sound files are removed
// (`voice_files_remove`; Rust keeps them for an empty transcript, a meeting ended for lost transcription, or `keepSound: true`). When that fires is decided by
// `voiceRemovalStep`. The job takes the meeting's folder when the relay goes down and carries on by itself, so a Start
// or a Clear right after Stop cannot lose it. `pending` holds the quit wait until the job has settled. A launch sweep
// does the same for meetings that ended after this code first ran on the computer and that an earlier run did not get to.
import { useEffect, useRef, useState } from "react";
import { removeVoiceFilesAfter, sweepVoiceFiles, type Outcome } from "@/modules/capture/lib/removeVoiceFiles";
import { voiceRemovalStep } from "@/modules/capture/lib/voiceRemovalStep";

/** The rollup's own fallback: when the end frame never comes the rollup fires after this long, and so does the job. */
export const ROLLUP_FALLBACK_MS = 20_000;
const SWEEP_DELAY_MS = 3000;
/** The whole job, from arming to its outcome: a call that hangs never keeps Arvid busy past this. */
export const PENDING_MAX_MS = 60_000;

interface Job { folder: string; writers: Array<Promise<void>>; timer: ReturnType<typeof setTimeout>; limit: ReturnType<typeof setTimeout> }

export interface VoiceFilesRemovalOpts {
  meetingOver: boolean;
  state: string;
  folderName: string | null;
  rollupDone: boolean;
  /** The sound writers' "closed" promises, read when the job arms. */
  writers: () => Array<Promise<void>>;
  /** One line per meeting, into that meeting's trace. */
  trace: (type: string, data: Record<string, unknown>) => void;
  /** The launch sweep's line, into the app's trace. */
  appTrace: (type: string, data: Record<string, unknown>) => void;
  remove?: (folder: string, writers: Array<() => Promise<void>>) => Promise<Outcome>;
  sweep?: () => Promise<number | null>;
  fallbackMs?: number;
  limitMs?: number;
}

export function useVoiceFilesRemoval(o: VoiceFilesRemovalOpts): { pending: boolean } {
  const [pending, setPending] = useState(false);
  const jobRef = useRef<Job | null>(null);
  const handledRef = useRef<string | null>(null);
  const optsRef = useRef(o);
  optsRef.current = o;

  const fire = () => {
    const job = jobRef.current;
    if (job === null) return;
    clearTimeout(job.timer);
    jobRef.current = null;
    handledRef.current = job.folder;
    const run = optsRef.current.remove ?? ((f, w) => removeVoiceFilesAfter(f, w));
    void run(job.folder, job.writers.map((p) => () => p)).then((outcome) => {
      // The trace of the meeting on screen is another meeting's once Start has moved on: then the line goes to the app trace.
      const sink = optsRef.current.folderName === job.folder ? optsRef.current.trace : optsRef.current.appTrace;
      try { sink("voice_files", outcome); } catch { /* a trace never breaks the meeting */ }
      clearTimeout(job.limit);
      setPending(false);
    });
  };

  useEffect(() => {
    const input = () => ({
      meetingOver: o.meetingOver, state: o.state, folderName: o.folderName, rollupDone: o.rollupDone,
      armed: jobRef.current?.folder ?? null, handled: handledRef.current,
    });
    let step = voiceRemovalStep(input());
    if (step === "arm" && o.folderName !== null) {
      jobRef.current = {
        folder: o.folderName, writers: o.writers(), timer: setTimeout(fire, o.fallbackMs ?? ROLLUP_FALLBACK_MS),
        limit: setTimeout(() => setPending(false), o.limitMs ?? PENDING_MAX_MS),
      };
      setPending(true);
      step = voiceRemovalStep(input());
    }
    if (step === "fire") fire();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.meetingOver, o.state, o.folderName, o.rollupDone]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void (optsRef.current.sweep ?? sweepVoiceFiles)().then((removed) => {
        try { optsRef.current.appTrace("voice_files", removed === null ? { at: "sweep", result: "error" } : { at: "sweep", removed }); } catch { /* never breaks launch */ }
      });
    }, SWEEP_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  return { pending };
}
