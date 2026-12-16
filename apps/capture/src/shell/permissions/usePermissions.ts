// Home's permissions checklist, webview side: asks Rust's `permissions_get` (the microphone's permission on macOS, read
// without asking) when Home shows and each time the window gets the focus again, so a permission taken away in System
// Settings brings the item back. "Allow" asks for the microphone the way a meeting does: a short `getUserMedia`, its
// tracks stopped at once, which shows the system's own prompt the first time. Call audio has no state to read (a refused
// tap records silence), so it is a line with a way to System Settings and nothing more. Imported by Checklist.tsx alone;
// never by the panel or the card (this folder is in panel-imports' FORBIDDEN_LOCAL).
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

/** The release sentinel for this feature (AGENTS.md): ≥ 1 in index-*.js, 0 in the panel's and the card's chunks. */
export const PERMISSIONS_COMMAND = "permissions_get";
export const MIC_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
/** Screen & System Audio Recording, where macOS keeps the call-audio permission (the screenshot's address too). */
export const CALL_AUDIO_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

export type MicState = "notAsked" | "allowed" | "denied" | "restricted" | "unknown";
const STATES: readonly string[] = ["notAsked", "allowed", "denied", "restricted", "unknown"];

/** Rust's answer as the microphone's state, or null when nothing is read here or the answer is not of its shape. */
export function readPermissions(v: unknown): MicState | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o.supported !== true || typeof o.microphone !== "string" || !STATES.includes(o.microphone)) return null;
  return o.microphone as MicState;
}

export interface PermissionsDeps {
  invoke: (cmd: string) => Promise<unknown>;
  openUrl: (url: string) => Promise<void>;
  /** Asks for the microphone and lets it go at once. */
  askMicrophone: () => Promise<void>;
  /** Calls `handler` each time the window gets the focus; returns the way to stop. */
  onFocus: (handler: () => void) => () => void;
}

async function askMicrophone(): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  for (const track of stream.getTracks()) track.stop();
}

const TAURI: PermissionsDeps = {
  invoke: (cmd) => invoke(cmd),
  openUrl: (url) => openUrl(url),
  askMicrophone,
  onFocus: (handler) => {
    window.addEventListener("focus", handler);
    return () => window.removeEventListener("focus", handler);
  },
};

export interface Permissions {
  microphone: MicState | null;
  asking: boolean;
  allowMicrophone: () => void;
  openMicrophoneSettings: () => void;
  openCallAudioSettings: () => void;
}

export function usePermissions(deps: PermissionsDeps = TAURI): Permissions {
  const [microphone, setMicrophone] = useState<MicState | null>(null);
  const [asking, setAsking] = useState(false);
  const alive = useRef(true);
  const read = useCallback(() => {
    deps.invoke(PERMISSIONS_COMMAND).then(
      (v) => { if (alive.current) setMicrophone(readPermissions(v)); },
      () => { if (alive.current) setMicrophone(null); },
    );
  }, [deps]);
  useEffect(() => {
    alive.current = true;
    read();
    const stop = deps.onFocus(read);
    return () => { alive.current = false; stop(); };
  }, [deps, read]);
  const allowMicrophone = useCallback(() => {
    setAsking(true);
    // A refusal is read back as "denied"; nothing else to say about it.
    deps.askMicrophone().catch(() => {}).finally(() => {
      if (!alive.current) return;
      setAsking(false);
      read();
    });
  }, [deps, read]);
  const open = useCallback((url: string) => { void deps.openUrl(url).catch(() => {}); }, [deps]);
  return {
    microphone,
    asking,
    allowMicrophone,
    openMicrophoneSettings: () => open(MIC_SETTINGS_URL),
    openCallAudioSettings: () => open(CALL_AUDIO_SETTINGS_URL),
  };
}
