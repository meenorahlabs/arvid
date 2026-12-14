// The open build's tap on core's create call. The open Vite and vitest configs
// give core's relay-events.ts this file in place of `@tauri-apps/plugin-http`
// (createTap.vite.ts), so `fetch` below is the only name core takes from the
// plugin. Every call goes to the plugin's fetch; a successful `POST …/api/events`
// answer is also read, from a copy of its body, and handed to the account
// meeting's figures. A refused create (402) is read the same way, from a copy,
// for the name of the account whose credits can't be used, and a refused create
// (422) the same way, for whether the platform refused the meeting's language
// (only the refusal named `language_not_offered` is that one). "Use my own credits
// for this meeting" arms a flag that rides the next create as `"credits": "own"`
// and is kept only while the create answers 502, 503, 504 or nothing. The flag,
// the name and the yes or no live in this module's memory only. Nothing is traced
// or logged.
import { useSyncExternalStore } from "react";
import { fetch as pluginFetch } from "@tauri-apps/plugin-http";
import { readPayerName } from "@/modules/capture/lib/credits";
import { readCreateAnswer } from "./accountBalance";
import { noteStartAnswer } from "./accountStart";
import { getSnapshot } from "./accountMeeting";

/** The one string that shows the tap is inside a bundle. */
export const TAP_MARKER = "arvid-open-create-tap";

let ownCredits = false;
let refused: string | null = null;
let languageNo = false;
const listeners = new Set<() => void>();

function setOwn(next: boolean): void {
  if (ownCredits === next) return;
  ownCredits = next;
  listeners.forEach((l) => l());
}

export const armOwnCredits = (): void => setOwn(true);
export const forgetOwnCredits = (): void => setOwn(false);
export const ownCreditsHeld = (): boolean => ownCredits;
export function subscribeOwnCredits(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const useOwnCreditsHeld = (): boolean => useSyncExternalStore(subscribeOwnCredits, ownCreditsHeld);

/** The name the last refused create gave, until the next create goes out. */
export const refusedPayer = (): string | null => refused;

/** Whether the last refused create was refused for the meeting's language, until the next create goes out. */
export const languageRefused = (): boolean => languageNo;

export function _resetCreateTapForTests(): void {
  ownCredits = false;
  refused = null;
  languageNo = false;
}

function isCreate(input: unknown, init: RequestInit | undefined): boolean {
  if (init?.method !== "POST") return false;
  try {
    const url = input instanceof Request ? input.url : String(input);
    return new URL(url).pathname === "/api/events";
  } catch {
    return false;
  }
}

/** `init` with `"credits": "own"` added to its JSON body; `init` itself when the body is not a JSON object. */
function withOwn(init: RequestInit | undefined): RequestInit | undefined {
  if (typeof init?.body !== "string") return init;
  try {
    const body: unknown = JSON.parse(init.body);
    if (typeof body !== "object" || body === null || Array.isArray(body)) return init;
    return { ...init, body: JSON.stringify({ ...body, credits: "own" }) };
  } catch {
    return init;
  }
}

async function readRefusedPayer(res: Response): Promise<string | null> {
  try {
    const body: unknown = await res.clone().json();
    if (typeof body !== "object" || body === null) return null;
    const b = body as { error?: unknown; payer?: unknown };
    return b.error === "payer_unavailable" ? readPayerName(b.payer) : null;
  } catch {
    return null;
  }
}

async function readLanguageRefused(res: Response): Promise<boolean> {
  try {
    const body: unknown = await res.clone().json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
    return (body as { error?: unknown }).error === "language_not_offered";
  } catch {
    return false;
  }
}

export function makeCreateTap(
  realFetch: typeof fetch,
  record: (body: unknown, at: number) => void,
  now: () => number = () => Date.now(),
): typeof fetch {
  return async (input, init) => {
    if (!isCreate(input, init)) return realFetch(input, init);
    refused = null;
    languageNo = false;
    // a fetch that throws (no answer) leaves the flag as it is
    const res = await realFetch(input, ownCredits ? withOwn(init) : init);
    if (res.status >= 200 && res.status <= 299) {
      forgetOwnCredits();
      try {
        record(await res.clone().json(), now());
      } catch {
        // an answer that cannot be read is handed on as it is
      }
    } else if (![502, 503, 504].includes(res.status)) {
      forgetOwnCredits();
      if (res.status === 402) refused = await readRefusedPayer(res);
      if (res.status === 422) languageNo = await readLanguageRefused(res);
    }
    return res;
  };
}

export const fetch: typeof pluginFetch = makeCreateTap(
  pluginFetch as unknown as typeof globalThis.fetch,
  (body, at) => {
    if (getSnapshot().mode === "account") {
      readCreateAnswer(body, at);
      noteStartAnswer(body);
    }
  },
) as typeof pluginFetch;
Object.defineProperty(fetch, "name", { value: TAP_MARKER });
