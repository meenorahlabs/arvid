// "Open in…", main's side. Once each time a meeting goes live (after it is live, never on the start path) main asks Rust
// which assistants are installed, and offers the answer only while the meeting records (live, reconnecting,
// interrupted). A failing, odd or late answer is no list and never delays or changes the meeting. A click asks Rust to
// open one offered key with the first message main builds from its own meeting at that moment (the typed title and the
// start); a refused open is dropped: nothing is shown, logged or tried again. "How to add it" opens the build's plugin
// page. The commands file (`lib/openInCommands.ts`) is the only one that names the two commands, and the pick lives in
// one store (`lib/openInPick.ts`) shared with a meeting's page: the panel only names a key to main.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PLUGIN } from "@/components/blocks/plugin-page";
import type { Locale, Translate } from "@/shell/services";
import {
  chosenOf, firstMessage, isAssistantKey, readAssistants, type AssistantKey,
} from "@/lib/assistantLink";
import { openInCommands, openInCommandsOver } from "@/lib/openInCommands";
import { openInPickFor, windowOpenInPick } from "@/lib/openInPick";
import type { PanelPhase } from "@/modules/capture/lib/panelBridge";

export interface UseOpenInLinksOptions {
  phase: PanelPhase;
  startedAt: Date | null;
  /** The typed title (`details.name`), never the folder seed. */
  title: string;
  t: Translate;
  locale: Locale;
  deps?: {
    invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    openUrl?: (url: string) => Promise<unknown>;
    store?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  };
}

const NONE: AssistantKey[] = [];

export function useOpenInLinks(opts: UseOpenInLinksOptions): {
  assistants: AssistantKey[];
  chosen: AssistantKey | null;
  open: (app: unknown) => void;
  openHelp: () => void;
} {
  const [kept, setKept] = useState<{ meeting: number; list: AssistantKey[] } | null>(null);
  const askedRef = useRef<number | null>(null);
  const latest = useRef(opts);
  latest.current = opts;

  const meeting = opts.startedAt ? opts.startedAt.getTime() : null;
  useEffect(() => {
    if (opts.phase !== "live" || meeting === null || askedRef.current === meeting) return;
    askedRef.current = meeting;
    const inv = latest.current.deps?.invoke;
    const commands = inv ? openInCommandsOver(inv) : openInCommands;
    const keep = (list: AssistantKey[]) => {
      if (askedRef.current === meeting) setKept({ meeting, list });
    };
    try {
      void Promise.resolve(commands.links()).then((answer) => keep(readAssistants(answer)), () => keep(NONE));
    } catch {
      keep(NONE);
    }
  }, [opts.phase, meeting]);

  const recording = opts.phase === "live" || opts.phase === "reconnecting" || opts.phase === "interrupted";
  const assistants = recording && kept !== null && kept.meeting === meeting ? kept.list : NONE;
  const offeredRef = useRef(assistants);
  offeredRef.current = assistants;

  // The last pick, from the one store a meeting's page shares; it is the choice only while this meeting offers it.
  const store = opts.deps?.store;
  const pick = useMemo(() => (store ? openInPickFor(store) : windowOpenInPick()), [store]);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const remembered = useSyncExternalStore(pick.subscribe, pick.get);
  const chosen = chosenOf(remembered, assistants);

  const open = useCallback((app: unknown) => {
    const o = latest.current;
    if (!isAssistantKey(app) || !offeredRef.current.includes(app) || !o.startedAt) return;
    pickRef.current.set(app);
    const commands = o.deps?.invoke ? openInCommandsOver(o.deps.invoke) : openInCommands;
    const text = firstMessage({ t: o.t, locale: o.locale }, o.title, o.startedAt);
    try {
      void Promise.resolve(commands.open(app, text)).catch(() => {});
    } catch {
      // A refused open is dropped.
    }
  }, []);

  const openHelp = useCallback(() => {
    void (async () => {
      try {
        const openUrl = latest.current.deps?.openUrl ?? (await import("@tauri-apps/plugin-opener")).openUrl;
        await openUrl(PLUGIN.page);
      } catch {
        // The page did not open; nothing is shown.
      }
    })();
  }, []);

  return { assistants, chosen, open, openHelp };
}
