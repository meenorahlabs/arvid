// The assistant notes of the meeting the notes page holds, read by main from Rust (the one file that names the read
// command; the panel gets the notes in its snapshot). Main reads once when the held meeting is first seen recording,
// every 5 seconds while it records, and once when recording ends; after that, until the meeting is let go, once per
// `readNow` (the tab opened) and once each time the window comes to the front. One read per meeting at a time, an
// answer counts only while its meeting is still held, `off` ends the reads for good, and any other refusal keeps what
// the tab had. The notes are null (no tabs) until the held meeting's first read answers text, an empty text too.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { readLiveNotes, type LiveNote } from "@/modules/capture/lib/liveNotes";
import type { PanelPhase } from "@/modules/capture/lib/panelBridge";

export const LIVE_NOTES_EVERY_MS = 5_000;

export interface UseLiveNotesOptions {
  phase: PanelPhase;
  /** The folder of the meeting the notes page holds, from go-live until Clear; null when none. */
  meetingId: string | null;
  deps?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
}

interface Kept {
  id: string;
  text: string;
  list: LiveNote[];
}

export function useLiveNotes(o: UseLiveNotesOptions): { notes: LiveNote[] | null; readNow: () => void } {
  const [kept, setKept] = useState<Kept | null>(null);
  const [off, setOff] = useState(false);
  const latest = useRef(o);
  latest.current = o;
  const offRef = useRef(false);
  const keptRef = useRef<Kept | null>(null);
  const flight = useRef<{ id: string } | null>(null);

  const read = useCallback(() => {
    const id = latest.current.meetingId;
    if (!id || offRef.current || flight.current?.id === id) return;
    const mark = { id };
    flight.current = mark;
    const done = () => {
      if (flight.current === mark) flight.current = null;
    };
    const invoke = latest.current.deps?.invoke ?? tauriInvoke;
    let asked: Promise<unknown>;
    try {
      asked = Promise.resolve(invoke("assistant_notes_read", { meetingId: id }));
    } catch (e) {
      asked = Promise.reject(e);
    }
    void asked.then(
      (answer) => {
        done();
        if (offRef.current || latest.current.meetingId !== id || typeof answer !== "string") return;
        const last = keptRef.current;
        if (last && last.id === id && last.text === answer) return;
        const next = { id, text: answer, list: readLiveNotes(answer) };
        keptRef.current = next;
        setKept(next);
      },
      (err) => {
        done();
        if (err === "off") {
          offRef.current = true;
          setOff(true);
        }
      },
    );
  }, []);

  const recording = o.meetingId !== null && (o.phase === "live" || o.phase === "reconnecting" || o.phase === "interrupted");
  const meetingId = o.meetingId;
  const wentLiveRef = useRef<string | null>(null);
  const wasRecordingRef = useRef<string | null>(null);

  useEffect(() => {
    if (recording && meetingId) {
      if (wentLiveRef.current !== meetingId) {
        wentLiveRef.current = meetingId;
        read();
      }
      wasRecordingRef.current = meetingId;
      const timer = setInterval(read, LIVE_NOTES_EVERY_MS);
      return () => clearInterval(timer);
    }
    if (wasRecordingRef.current !== null && wasRecordingRef.current === meetingId) read();
    wasRecordingRef.current = null;
    return undefined;
  }, [recording, meetingId, read]);

  const readIdle = useCallback(() => {
    const cur = latest.current;
    const rec = cur.phase === "live" || cur.phase === "reconnecting" || cur.phase === "interrupted";
    if (cur.meetingId && !rec) read();
  }, [read]);

  useEffect(() => {
    window.addEventListener("focus", readIdle);
    return () => window.removeEventListener("focus", readIdle);
  }, [readIdle]);

  const notes = off || !meetingId ? null : kept && kept.id === meetingId ? kept.list : null;
  return { notes, readNow: readIdle };
}
