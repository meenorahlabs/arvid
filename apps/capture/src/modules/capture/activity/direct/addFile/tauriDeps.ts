// The real `Deps` of the added-file module: the Documents folder, the http plugin's fetch (never core's tapped one), the
// Rust command that sends the sound, the window's own storage and clock. The session gives only what it alone knows.
import { Channel, invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { readStampSource } from "@/lib/meetingStamp";
import { encodeForWire } from "@/modules/capture/lib/imageWire";
import { tauriDocs } from "./docs";
import type { Deps } from "./wire";

const STORE_KEY = "arvid-capture.fileOffer";

export function tauriDeps(own: Pick<Deps, "appVersion" | "recording" | "changed" | "onTrace">): Deps {
  return {
    ...own,
    docs: tauriDocs,
    stamp: () => readStampSource(),
    account: async () => (await invoke("arvid_account_get")) as { server: string; key: string },
    fetch: (input, init) => tauriFetch(input, init),
    soundSize: (folder) => invoke<number>("added_sound_size", { folder }),
    clearSounds: () => invoke("added_sounds_clear"),
    putSound: ({ folder, url, headers, bytes, limitS }, onSent) => {
      const onSentChannel = new Channel<number>();
      onSentChannel.onmessage = onSent;
      return invoke("added_sound_put", { folder, url, headers, bytes, limitS, onSent: onSentChannel });
    },
    encode: encodeForWire,
    store: {
      get: () => { try { return localStorage.getItem(STORE_KEY); } catch { return null; } },
      set: (text) => { try { if (text === null) localStorage.removeItem(STORE_KEY); else localStorage.setItem(STORE_KEY, text); } catch { /* no storage */ } },
    },
    online: () => navigator.onLine,
  };
}
