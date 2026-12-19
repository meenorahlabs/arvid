// "Open in…" on a finished meeting's page. Each time a page opens (its `id` is new) it asks Rust which assistants are
// installed, once; the answer is kept only while the page is still the one it was asked for. A failing, odd or
// never-coming answer is no list, and nothing is shown or logged. A click opens one offered key with the message built
// at that moment; a refused open is dropped. The pick is the one store (`lib/openInPick.ts`) the notes bar shares.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { chosenOf, isAssistantKey, readAssistants, type AssistantKey } from "@/lib/assistantLink";
import { openInPickFor, windowOpenInPick, type PickStorage } from "@/lib/openInPick";
import type { OpenInCommands } from "@/lib/openInCommands";

const NONE: AssistantKey[] = [];

export function useOpenInPage(opts: {
  id: string;
  commands: OpenInCommands | undefined;
  message: () => string;
  deps?: { store?: PickStorage };
}): { assistants: AssistantKey[]; chosen: AssistantKey | null; open: (app: unknown) => void } {
  const { id, commands } = opts;
  const [kept, setKept] = useState<{ id: string; list: AssistantKey[] } | null>(null);
  const latest = useRef(opts);
  latest.current = opts;

  useEffect(() => {
    if (!commands) return;
    let current = true;
    const keep = (list: AssistantKey[]) => {
      if (current) setKept({ id, list });
    };
    try {
      void Promise.resolve(commands.links()).then((answer) => keep(readAssistants(answer)), () => keep(NONE));
    } catch {
      keep(NONE);
    }
    return () => { current = false; };
  }, [id, commands]);

  const assistants = commands && kept !== null && kept.id === id ? kept.list : NONE;
  const offeredRef = useRef(assistants);
  offeredRef.current = assistants;

  const store = opts.deps?.store;
  const pick = store ? openInPickFor(store) : windowOpenInPick();
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const remembered = useSyncExternalStore(pick.subscribe, pick.get);
  const chosen = chosenOf(remembered, assistants);

  const open = useCallback((app: unknown) => {
    const o = latest.current;
    if (!o.commands || !isAssistantKey(app) || !offeredRef.current.includes(app)) return;
    pickRef.current.set(app);
    try {
      void Promise.resolve(o.commands.open(app, o.message())).catch(() => {});
    } catch {
      // A refused open is dropped.
    }
  }, []);

  return { assistants, chosen, open };
}
