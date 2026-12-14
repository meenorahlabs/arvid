// Fakes for tests around adding a sound file that need no page: a file, the Norwegian words, what Capture gives the page
// and the Meetings screen, and an audio element that moves. Files are Node's own: jsdom's can't be read in parts.
import { File as NodeFile } from "node:buffer";
import { act } from "@testing-library/react";
import { vi } from "vitest";
import { nb } from "@/shell/i18n/nb";
import type { Translate } from "@/shell/services";

export const NOW = new Date(2026, 11, 7, 9, 0, 0);
export const MADE = new Date(2026, 11, 3, 10, 2, 0);
export const OFFER = { offered: true, minute: 7, photo: 10, maxMinutes: 300, kinds: ["m4a", "mp3", "wav", "flac", "ogg", "opus", "3gp"], maxBytes: 1_500_000_000 };

export const NB: Translate = ((key: string, p: Record<string, unknown> = {}) =>
  ((nb as Record<string, string>)[key] ?? `missing ${key}`).replace(/\{(\w+)\}/g, (m, k: string) => (k in p ? String(p[k]) : m))) as Translate;

export const file = (name: string, type = "") => new NodeFile([new Uint8Array([1, 2, 3])], name, { type, lastModified: +MADE }) as unknown as File;
/** A file that says it has this many bytes. */
export const sized = (name: string, size: number) => Object.defineProperty(file(name), "size", { value: size });
export const REC = "Strandveien 12.m4a";

export function fakeAdded() {
  const listeners = new Set<() => void>();
  const f = {
    offered: OFFER as unknown, inputs: [] as Array<Record<string, any>>, items: [] as Array<{ folder: string; name: string; state: unknown }>,
    answer: (async () => ({ ok: true, folder: "strandveien-12_2026-12-03_100200" })) as () => Promise<unknown>,
    live: false,
    known: () => f.offered, offer: vi.fn(async () => f.offered),
    add: vi.fn(async (input: Record<string, any>) => { f.inputs.push(input); return f.answer(); }),
    list: () => f.items, state: (folder: string) => f.items.find((i) => i.folder === folder)?.state ?? null, look: async (folder: string) => f.state(folder),
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    tell: (items = f.items) => act(() => { f.items = [...items]; for (const l of [...listeners]) l(); }),
    tryAgain: vi.fn(), topUp: vi.fn(), sound: async () => REC, recording: () => f.live,
  };
  return f;
}

/** jsdom plays nothing: the two calls move the element's own events. */
export function playable() {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { this.dispatchEvent(new Event("play")); return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { this.dispatchEvent(new Event("pause")); });
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
}
