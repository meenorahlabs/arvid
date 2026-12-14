// apps/capture/src/modules/capture/lib/failReasonKeys.ts
//
// A failure the client names (MEE-207) reads as a sentence, not a stack of
// "Error: … failed (401)". Shared between UploadView and LinkView — both
// tabs' failed rows read the same job list, so the reason copy is one map,
// not two. `as const` keeps each value a literal key, which `t()` accepts as
// a `MessageKey` once the keys exist in `en.ts`, so nothing else needs
// importing.
import type { FailReason } from "@/modules/capture/lib/uploadJobs";

export const REASON_KEY = {
  "interrupted": "capture.upload.reason.interrupted",
  "not-started": "capture.upload.reason.notStarted",
  "unauthorized": "capture.upload.reason.unauthorized",
  "unknown-job": "capture.upload.reason.unknownJob",
  "result-missing": "capture.upload.reason.resultMissing",
} as const satisfies Record<FailReason, string>;
