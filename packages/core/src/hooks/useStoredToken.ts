import { useEffect, useState } from "react";
import { load, type Store } from "@tauri-apps/plugin-store";

const STORE_FILE = "secrets.json";
const TOKEN_KEY = "customerToken";

/**
 * Persists the customer token in tauri-plugin-store. Returns [token, setToken]
 * like useState, but reads from disk on mount and writes through on each change.
 *
 * If the store is unavailable for any reason (plugin not loaded, capability
 * missing, FS error), falls back to in-memory state — the UI still works.
 */
export function useStoredToken(): [string, (next: string) => void] {
  const [token, setTokenLocal] = useState("");
  const [store, setStore] = useState<Store | null>(null);

  // Load store + initial value on mount.
  useEffect(() => {
    let cancelled = false;
    load(STORE_FILE, { autoSave: true, defaults: {} })
      .then(async (s) => {
        if (cancelled) return;
        const v = await s.get<string>(TOKEN_KEY);
        if (typeof v === "string") setTokenLocal(v);
        setStore(s);
      })
      .catch((e) => {
        // Best-effort: keep working in-memory only.
        console.warn("[useStoredToken] store unavailable:", e);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const setToken = (next: string) => {
    setTokenLocal(next);
    if (store) {
      void store.set(TOKEN_KEY, next).catch(() => {});
    }
  };

  return [token, setToken];
}
