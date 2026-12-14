// The open build's photo describer, one function that decides WHEN a photo is
// described, not when the describer is built: the session builds it again on
// every render, and the holder learns the event id in an effect one render
// later. At call time:
//
//   account mode, with a server, a key and an event id: the shared vision
//     describer, against the account's `/api/events/<id>/describe`, with the
//     account's key;
//   account mode, with no event yet: fails (recorded as `failed`), no call made;
//   otherwise: Direct mode's describer (`ai_describe_image`).
//
// An answer's photos left reaches the account's figures when the describe
// resolves; a refusal at the photo limit reaches them as a refusal.
//
// `ai_describe_image` is never called while the holder's mode is `account`: the
// Rust side has no AI of its own for an account.
import { makeDescribeImage as makeVisionDescribe, resetVisionLatch as resetVision, visionDisabled as visionLatched, VisionError, type VisionDeps } from "@/modules/capture/lib/visionApi";
import { photoLimitOf, type DescribeImage } from "@/modules/capture/lib/visualContext";
import { makeDescribeImage as makeDirectDescribe, resetVisionLatch as resetDirect, visionDisabled as directLatched, type DirectDescribeDeps } from "./describe";
import { getSnapshot } from "./accountMeeting";
import { getBalance, notePhotosLeft, notePhotosRefused } from "./accountBalance";

export function resetVisionLatch(): void {
  resetVision();
  resetDirect();
}

export function visionDisabled(): boolean {
  return getSnapshot().mode === "account" ? visionLatched() : directLatched();
}

export function makeDescribeImage(deps: DirectDescribeDeps): DescribeImage {
  return (photo) => {
    const m = getSnapshot();
    if (m.mode !== "account") return makeDirectDescribe(deps)(photo);
    if (!m.server || !m.key || !m.eventId) return Promise.reject(new Error("describe: unavailable"));
    // The answer's photos left is held until the describe resolves; the refusal's 0 is never a photo taken.
    let noted: number | null = null;
    const vision: VisionDeps = {
      baseUrl: m.server,
      token: m.key,
      path: `/api/events/${encodeURIComponent(m.eventId)}/describe`,
      lang: deps.lang,
      context: deps.context,
      fetchImpl: deps.fetchImpl,
      encode: deps.encode,
      onTrace: deps.onTrace,
      onPhotosLeft: (left) => { noted = left; },
    };
    return makeVisionDescribe(vision)(photo).then(
      (out) => {
        if (noted !== null) notePhotosLeft(m.eventId, noted);
        return out;
      },
      (rejection: unknown) => {
        if (photoLimitOf(rejection)?.kind !== "photos") throw rejection;
        const figures = getBalance();
        const credits = figures && figures.eventId === m.eventId ? figures.credits : undefined;
        notePhotosRefused(m.eventId);
        // On a credits meeting the refusal is the balance reaching the minus limit.
        if (credits && rejection instanceof VisionError) {
          throw new VisionError(rejection.reason, {
            status: rejection.status, error: rejection.error, maxBytes: rejection.maxBytes,
            photoLimit: credits.payer === undefined
              ? { kind: "credits", limit: credits.limit }
              : { kind: "credits", limit: credits.limit, payer: credits.payer },
          });
        }
        throw rejection;
      },
    );
  };
}
