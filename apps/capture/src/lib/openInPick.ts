// The one remembered pick of "Open in…", which the notes bar's hook and a finished meeting's page both read and write,
// so a pick in one place is the choice in the other at once. It is kept under OPEN_IN_STORE_KEY in the window's own
// storage. One store per storage object. While someone listens it keeps the value it read when the first listener
// came, or the last pick; while no one listens it reads the storage at each ask. It never writes on read and never
// clears or removes the key.
import { OPEN_IN_STORE_KEY, type AssistantKey } from "@/lib/assistantLink";

export interface PickStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface OpenInPick {
  get(): string | null;
  set(key: AssistantKey): void;
  subscribe(listener: () => void): () => void;
}

const stores = new WeakMap<object, OpenInPick>();

function read(storage: PickStorage): string | null {
  try {
    return storage.getItem(OPEN_IN_STORE_KEY);
  } catch {
    return null;
  }
}

/** One store per storage object: the same storage always gets the same store. */
export function openInPickFor(storage: PickStorage): OpenInPick {
  const known = stores.get(storage);
  if (known) return known;
  const listeners = new Set<() => void>();
  let held: string | null = null;
  const pick: OpenInPick = {
    get() {
      return listeners.size > 0 ? held : read(storage);
    },
    set(key) {
      held = key;
      try {
        storage.setItem(OPEN_IN_STORE_KEY, key);
      } catch {
        // The pick holds while someone listens.
      }
      for (const l of Array.from(listeners)) l();
    },
    subscribe(listener) {
      // A listener is its own entry even when the same function comes twice.
      const entry = () => listener();
      if (listeners.size === 0) held = read(storage);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
  };
  stores.set(storage, pick);
  return pick;
}

/** A storage that holds nothing and writes nothing, for a window whose storage cannot be reached. */
const EMPTY: PickStorage = { getItem: () => null, setItem: () => {} };

export function windowOpenInPick(): OpenInPick {
  let storage: PickStorage;
  try {
    storage = window.localStorage;
  } catch {
    storage = EMPTY;
  }
  return openInPickFor(storage);
}
