// What a new meeting still needs before it can record, in one place for the two that ask: the setup box (what it asks
// for next) and the meeting-detected card (the line it shows: what the box will have chosen).
import type { MessageKey, Translate } from "@/shell/services";
import { languageLabel, type AppLanguage } from "./languages";

/** What the box asks for next, in the order it is asked. */
export type SetupHint = Extract<MessageKey, "capture.setup.connectFirst" | "capture.setup.pickWhere" | "capture.setup.pickYours" | "capture.setup.pickTheir">;

/** The first thing still missing, or `null` when the meeting has everything it needs. */
export function setupHint({ needsConnect, pickedWhere, dual, youPressed, theirPressed }: {
  needsConnect: boolean; pickedWhere: boolean; dual: boolean; youPressed: string | null; theirPressed: string | null;
}): SetupHint | null {
  return needsConnect ? "capture.setup.connectFirst"
    : !pickedWhere ? "capture.setup.pickWhere"
    : youPressed === null ? "capture.setup.pickYours"
    : dual && theirPressed === null ? "capture.setup.pickTheir" : null;
}

/** A language the service in use takes, else `null`. */
export function taken(code: string | null, offered: readonly AppLanguage[]): string | null {
  return code !== null && offered.some((l) => l.code === code) ? code : null;
}

/** The microphone's name as the system gives it, a short id when it has none, or "" for none yet. */
export function micLabel(t: Translate, devices: readonly MediaDeviceInfo[], deviceId: string): string {
  const d = devices.find((x) => x.deviceId === deviceId);
  if (d?.label) return d.label;
  return deviceId ? t("capture.setup.micFallback", { id: deviceId.slice(0, 6) }) : "";
}

/** The card's line ("Online call · Norwegian ⇄ English · MacBook mic"), or `null` when a new meeting would not have
 *  everything it needs: then the card says nothing about it, and its Start opens the box. The where is what the box
 *  would preset: an event with a video link makes an online call, else the last meeting's choice. */
export function cardLine({ t, ready, needsConnect, lastWhere, eventOnline, yourLang, theirLang, offered, devices, deviceId }: {
  t: Translate; ready: boolean; needsConnect: boolean; lastWhere: boolean | null; eventOnline: boolean;
  yourLang: string | null; theirLang: string | null; offered: readonly AppLanguage[];
  devices: readonly MediaDeviceInfo[]; deviceId: string;
}): string | null {
  if (!ready) return null;
  const dual = eventOnline || lastWhere === true;
  const youPressed = taken(yourLang, offered);
  const theirPressed = taken(theirLang, offered);
  const pickedWhere = eventOnline || lastWhere !== null;
  if (setupHint({ needsConnect, pickedWhere, dual, youPressed, theirPressed }) !== null) return null;
  const you = languageLabel(youPressed!, t);
  const langs = dual ? `${you} ⇄ ${languageLabel(theirPressed!, t)}` : you;
  const where = t(dual ? "capture.setup.online" : "capture.setup.room");
  return [where, langs, micLabel(t, devices, deviceId)].filter(Boolean).join(" · ");
}
