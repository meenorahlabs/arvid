// Settings → Meetings in Arvid Staging: "Copy my meetings from Arvid". Rust offers the copy only in Arvid Staging
// (`arvid_copy_offered`); a press asks `arvid_copy_run` with the choice and Rust answers with counts or a word. This
// is the data side of the part (beside meetingsFolder.ts and assistants.ts); SettingsModal draws it.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Translate } from "../i18n";

export const ARVID_COPY_OFFERED = "arvid_copy_offered";
export const ARVID_COPY_RUN = "arvid_copy_run";

export type CopySince = "30d" | "all";

export interface CopyCounts { copied: number; here: number; failed: number }

export type CopyAnswer = CopyCounts | "off" | "busy" | "running" | "none" | "noneRecent" | "unreadable" | "failed";

export interface CopyResult { since: CopySince; answer: CopyAnswer }

export interface ArvidCopy {
  copying: boolean;
  /** Rust's last answer with the choice the press was made with; null before a press, while copying, and after Settings closes. */
  result: CopyResult | null;
  run(since: CopySince): void;
}

const WORDS = ["off", "busy", "running", "none", "noneRecent", "unreadable"] as const;

/** Rust's answer as a CopyAnswer: counts of three whole numbers, one of its words, else failed. */
function toAnswer(raw: unknown): CopyAnswer {
  if (typeof raw === "string") return (WORDS as readonly string[]).includes(raw) ? (raw as CopyAnswer) : "failed";
  if (typeof raw === "object" && raw !== null) {
    const { copied, here, failed } = raw as Record<string, unknown>;
    if ([copied, here, failed].every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0)) {
      return { copied, here, failed } as CopyCounts;
    }
  }
  return "failed";
}

/** The copy, or null until Rust says it is offered (exactly `true`, asked once when the shell mounts). */
export function useArvidCopy(settingsOpen: boolean): ArvidCopy | null {
  const [offered, setOffered] = useState(false);
  const [copying, setCopying] = useState(false);
  const [result, setResult] = useState<CopyResult | null>(null);
  const openRef = useRef(settingsOpen);
  openRef.current = settingsOpen;
  const copyingRef = useRef(false);
  const liveRef = useRef(true);

  useEffect(() => {
    liveRef.current = true;
    void (async () => {
      try {
        const answer = await invoke<unknown>(ARVID_COPY_OFFERED);
        if (liveRef.current && answer === true) setOffered(true);
      } catch {
        // Not offered here: nothing is drawn.
      }
    })();
    return () => { liveRef.current = false; };
  }, []);

  useEffect(() => {
    if (!settingsOpen) setResult(null);
  }, [settingsOpen]);

  const run = useCallback((since: CopySince) => {
    if (copyingRef.current) return;
    copyingRef.current = true;
    setCopying(true);
    setResult(null);
    void (async () => {
      let answer: CopyAnswer;
      try {
        answer = toAnswer(await invoke<unknown>(ARVID_COPY_RUN, { since }));
      } catch {
        answer = "failed";
      }
      copyingRef.current = false;
      if (!liveRef.current) return;
      setCopying(false);
      if (openRef.current) setResult({ since, answer });
    })();
  }, []);

  return offered ? { copying, result, run } : null;
}

function counted(t: Translate, one: "Copied" | "Here" | "Failed", n: number): string {
  const key = `shell.settings.arvidCopy${one}${n === 1 ? "One" : "Many"}` as const;
  return t(key, { count: n });
}

/** The line under the button for a result; null for `off` and `running`. `notice` is true where the person is asked to do something. */
export function copyLine(result: CopyResult, t: Translate): { text: string; notice: boolean } | null {
  const a = result.answer;
  if (typeof a === "object") {
    if (a.copied === 0 && a.failed === 0) {
      return { text: t(result.since === "all" ? "shell.settings.arvidCopyNothingAll" : "shell.settings.arvidCopyNothingRecent"), notice: false };
    }
    const parts: string[] = [];
    if (a.copied > 0) parts.push(counted(t, "Copied", a.copied));
    if (a.here > 0) parts.push(counted(t, "Here", a.here));
    if (a.failed > 0) parts.push(counted(t, "Failed", a.failed));
    return { text: parts.join(" "), notice: false };
  }
  switch (a) {
    case "none": return { text: t("shell.settings.arvidCopyNone"), notice: false };
    case "noneRecent": return { text: t("shell.settings.arvidCopyNoneRecent"), notice: false };
    case "busy": return { text: t("shell.settings.arvidCopyWait"), notice: true };
    case "unreadable":
    case "failed": return { text: t("shell.settings.arvidCopyUnreadable"), notice: true };
    default: return null;
  }
}
