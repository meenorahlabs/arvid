// One meeting file at a time, in this window only (memory, no Tauri). A meeting that is still being recorded is
// HELD: its meeting.json belongs to the live writer, so a rename of it is refused. `inTurn` runs the jobs that write
// a meeting's file one after the other (a rename, the late `amend`); a failed job does not stop the next. A rename that
// went through is remembered as the name ("" = cleared, undefined = no rename since), so a later amend of an older
// body writes the new name, or none.

const held = new Set<string>();
const tails = new Map<string, Promise<void>>();
const renamed = new Map<string, string>();

export const hold = (id: string): void => { held.add(id); };
export const release = (id: string): void => { held.delete(id); };
export const isHeld = (id: string): boolean => held.has(id);

export function inTurn<T>(id: string, job: () => Promise<T> | T): Promise<T> {
  const run = (tails.get(id) ?? Promise.resolve()).then(job);
  const tail = run.then(() => {}, () => {});
  tails.set(id, tail);
  void tail.then(() => { if (tails.get(id) === tail) tails.delete(id); });
  return run;
}

export function setRenamed(id: string, name: string): void { renamed.set(id, name); }
export const renamedTo = (id: string): string | undefined => renamed.get(id);
