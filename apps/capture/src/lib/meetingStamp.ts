// The window's half of the meeting stamp: what Rust knows (this computer, the signed-in owner, what makes each
// output) is read once with `meeting_stamp_get`, and `stampOf` turns it into the fields a writer spreads into the
// meta it writes. An Arvid account meeting adds the Start answer's account, person and profile number. Every
// meeting is private. The serializer filters what is inside the owner and madeWith records.
import { invoke } from "@tauri-apps/api/core";
import type { MadeBy, MadeWith, MeetingMetadata, MeetingOwner, Visibility } from "@/lib/meeting-metadata";

export interface StampSource {
  deviceId?: string;
  owner?: MeetingOwner;
  madeWith?: MadeWith;
}

export interface StartAnswer {
  owner?: { account: string; person?: string };
  profile?: number;
}

export type StampFields = Pick<MeetingMetadata, "appVersion" | "owner" | "deviceId" | "visibility" | "madeWith">;

const KINDS = ["google", "microsoft", "arvid-account"];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What Rust answers for the stamp; never rejects, and a value of the wrong kind is dropped. */
export async function readStampSource(
  invokeFn: (cmd: string, args?: unknown) => Promise<unknown> = (cmd) => invoke(cmd),
): Promise<StampSource> {
  try {
    const answer = await invokeFn("meeting_stamp_get");
    if (!isObject(answer)) return {};
    const out: StampSource = {};
    if (typeof answer.deviceId === "string" && answer.deviceId !== "") out.deviceId = answer.deviceId;
    if (isObject(answer.owner) && typeof answer.owner.kind === "string" && KINDS.includes(answer.owner.kind)) {
      out.owner = answer.owner as unknown as MeetingOwner;
    }
    if (isObject(answer.madeWith)) out.madeWith = answer.madeWith as MadeWith;
    return out;
  } catch {
    return {};
  }
}

function ownerOf(source: StampSource, start: StartAnswer | null | undefined): MeetingOwner | undefined {
  const account = start?.owner?.account;
  const accountMeeting = source.owner ? source.owner.kind === "arvid-account" : account !== undefined;
  if (!accountMeeting) return source.owner;
  const owner: MeetingOwner = { kind: "arvid-account" };
  if (account !== undefined) {
    owner.account = account;
    if (start?.owner?.person !== undefined) owner.person = start.owner.person;
  }
  return owner;
}

function madeWithOf(made: MadeWith | undefined, profile: number | undefined): MadeWith | undefined {
  if (!made) return undefined;
  const number = typeof profile === "number" && Number.isInteger(profile) && profile >= 1 ? profile : undefined;
  const out: MadeWith = {};
  for (const key of ["transcript", "summary", "pictures"] as const) {
    const by: MadeBy | undefined = made[key];
    if (!by) continue;
    out[key] = by.service === "arvid-platform" && number !== undefined ? { ...by, profile: number } : by;
  }
  return out;
}

/** The stamp fields for one meeting, upload or Help question. Pure. */
export function stampOf(
  source: StampSource,
  appVersion: string | undefined,
  o: { start?: StartAnswer | null; made: boolean; visibility?: Visibility },
): StampFields {
  const out: StampFields = { visibility: o.visibility === "team" ? "team" : "private" };
  if (typeof appVersion === "string" && appVersion !== "") out.appVersion = appVersion;
  if (source.deviceId) out.deviceId = source.deviceId;
  const owner = ownerOf(source, o.start);
  if (owner) out.owner = owner;
  if (o.made) {
    const madeWith = madeWithOf(source.madeWith, o.start?.profile);
    if (madeWith) out.madeWith = madeWith;
  }
  return out;
}
