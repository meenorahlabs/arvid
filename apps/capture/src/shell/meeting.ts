// The shell's meeting bus (MEE-236): the one object through which the module
// that RUNS the meeting (Capture) tells any other module what is running and
// what its caption stream says. Rule 2 forbids a module importing another; the
// shell owns this so neither has to. A plain object, no React — Shell.tsx holds
// one in useState (a lifetime holder, not a memo) and puts the same one on
// every module's services value (`ShellServices.meeting`); the contract is
// `MeetingService` in contract.ts.
//
// Handlers are consumers. A consumer's bug must not break the publisher — the
// Activity's stream loop — so every handler call is caught and console.error'ed
// and the rest still hear; the diagnostic fan-out in Shell.tsx has the same
// shape for the same reason. `setCurrent` compares by field, not identity: the
// Activity may set it on every render while the meeting itself changes twice.
import type { AddedFilesService, MeetingFrame, MeetingRef, MeetingService } from "./contract";

/** Every field of `MeetingRef`, so `sameRef` compares ALL of them: a fifth
 *  field on the type fails tsc here until it is added — a compare that
 *  silently skipped a field would swallow that field's changes. */
const REF_KEYS: Record<keyof MeetingRef, true> = {
  eventId: true,
  folderName: true,
  startedAt: true,
  assistEnabled: true,
};

function sameRef(a: MeetingRef | null, b: MeetingRef | null): boolean {
  if (a === null || b === null) return a === b;
  return (Object.keys(REF_KEYS) as Array<keyof MeetingRef>).every((k) => a[k] === b[k]);
}

/** Call every handler with `value`; one that throws is reported and skipped. */
function fanOut<T>(handlers: ReadonlySet<(value: T) => void>, value: T, what: string): void {
  for (const handler of handlers) {
    try {
      handler(value);
    } catch (e) {
      console.error(`[shell] meeting ${what} handler threw`, e);
    }
  }
}

export function createMeetingBus(): MeetingService {
  let current: MeetingRef | null = null;
  const currentHandlers = new Set<(ref: MeetingRef | null) => void>();
  const frameHandlers = new Set<(frame: MeetingFrame) => void>();
  const folderHandlers = new Set<(folderName: string) => void>();
  const passHandlers = new Set<(value: undefined) => void>();
  let syncer: ((folderName: string) => void) | null = null;
  let added: AddedFilesService | null = null;

  return {
    folderComplete(folderName) {
      fanOut(folderHandlers, folderName, "folder");
    },
    subscribeFolderComplete(handler) {
      folderHandlers.add(handler);
      return () => {
        folderHandlers.delete(handler);
      };
    },
    passEnded() {
      fanOut(passHandlers, undefined, "pass");
    },
    subscribePassEnded(handler) {
      const wrapped = () => handler();
      passHandlers.add(wrapped);
      return () => {
        passHandlers.delete(wrapped);
      };
    },
    getCurrent: () => current,
    subscribeCurrent(handler) {
      currentHandlers.add(handler);
      return () => {
        currentHandlers.delete(handler);
      };
    },
    subscribe(handler) {
      frameHandlers.add(handler);
      return () => {
        frameHandlers.delete(handler);
      };
    },
    setCurrent(ref) {
      if (sameRef(current, ref)) return;
      current = ref;
      fanOut(currentHandlers, ref, "current");
    },
    publish(frame) {
      fanOut(frameHandlers, frame, "frame");
    },
    syncFolder(folderName) {
      syncer?.(folderName);
    },
    registerSyncer(fn) {
      syncer = fn;
      // Only the registration that owns the slot may clear it: a stale
      // unregister must not take a later syncer down with it.
      return () => {
        if (syncer === fn) syncer = null;
      };
    },
    addedFiles: () => added,
    registerAddedFiles(service) {
      added = service;
      return () => {
        if (added === service) added = null;
      };
    },
  };
}
