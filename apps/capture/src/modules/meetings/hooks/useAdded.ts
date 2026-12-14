// What the Meetings screen knows of added sound files: the service Capture put on the meeting bus (null in the team build),
// its list followed as it changes, and for one meeting its sound file's name and state. A folder this session knows nothing
// of is looked at once; a state that comes from the session replaces what was seen.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AddedFilesService, AddedState } from "@/shell/contract";
import { useShell } from "@/shell/services";

type Entry = { folder: string; name: string; state: AddedState };
const NONE: readonly Entry[] = [];
const quiet = () => () => {};

/** The service, or null where there is none. */
export function useAddedService(): AddedFilesService | null {
  return useShell().meeting.addedFiles();
}

/** The files of this session, again whenever something about them changes. */
export function useAddedList(service: AddedFilesService | null): readonly Entry[] {
  return useSyncExternalStore(service ? service.subscribe : quiet, service ? service.list : () => NONE);
}

export interface AddedMeeting {
  service: AddedFilesService;
  /** The sound file's name, from `meeting.json`; null while it is not known, and for any meeting that is not an added recording. */
  sound: string | null;
  state: AddedState | null;
  /** The name of the file that is written before this one. */
  before: string | null;
}

/** The added-recording view of one meeting, or null when there is no service. */
export function useAddedMeeting(id: string): AddedMeeting | null {
  const service = useAddedService();
  const list = useAddedList(service);
  const [sound, setSound] = useState<{ id: string; name: string | null } | null>(null);
  const [seen, setSeen] = useState<{ id: string; state: AddedState | null } | null>(null);
  const own = service?.state(id) ?? null;

  useEffect(() => {
    if (!service) return;
    let alive = true;
    service.sound(id).then((name) => { if (alive) setSound({ id, name }); }, () => {});
    return () => { alive = false; };
  }, [service, id]);
  useEffect(() => {
    if (!service || own) return;
    let alive = true;
    service.look(id).then((state) => { if (alive) setSeen({ id, state }); }, () => {});
    return () => { alive = false; };
  }, [service, id, own === null]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!service) return null;
  const mine = list.findIndex((e) => e.folder === id);
  const first = list.slice(0, mine < 0 ? 0 : mine);
  const ahead = first.find((e) => e.state.at === "working") ?? first.find((e) => e.state.at === "waiting");
  return {
    service,
    sound: sound?.id === id ? sound.name : null,
    state: own ?? (seen?.id === id ? seen.state : null),
    before: ahead?.name ?? null,
  };
}

/** The state of each row of the list: this session's, else what the folder says, asked once per row and again when the
 *  service's set of files changes. */
export function useAddedRows(service: AddedFilesService | null, ids: readonly string[]): (id: string) => AddedState | null {
  const list = useAddedList(service);
  const shape = list.map((e) => e.folder).join("\n");
  const [seen, setSeen] = useState<{ shape: string; states: ReadonlyMap<string, AddedState | null> }>({ shape, states: new Map() });
  const states = seen.shape === shape ? seen.states : new Map<string, AddedState | null>();
  const asked = useRef({ service, shape, ids: new Set<string>() });
  if (asked.current.shape !== shape || asked.current.service !== service) asked.current = { service, shape, ids: new Set() };
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!service) return;
    const round = asked.current;
    for (const id of ids) {
      if (round.ids.has(id) || service.state(id) !== null) continue;
      round.ids.add(id);
      service.look(id).then((state) => {
        if (alive.current && asked.current === round) setSeen((s) => ({ shape, states: new Map(s.shape === shape ? s.states : []).set(id, state) }));
      }, () => {});
    }
  });
  return (id) => service?.state(id) ?? states.get(id) ?? null;
}
