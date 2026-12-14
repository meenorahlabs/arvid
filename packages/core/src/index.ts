// @arvid/core — public surface (the shared engine).
// Apps may import via this barrel or via subpaths (@arvid/core/hooks/...).
// Expanded as the meeting app consumes more of the engine.

export { useRelayConnection } from "@arvid/core/hooks/useRelayConnection";
export type { ConnectionState } from "@arvid/core/hooks/useRelayConnection";
export { useCaptions } from "@arvid/core/hooks/useCaptions";
export type {
  Captions,
  CaptionEntry,
  SourceTranscript,
  Summary,
  CaptionsPhase,
} from "@arvid/core/hooks/useCaptions";
export { useEventStream } from "@arvid/core/hooks/useEventStream";
export type { EventStream, CaptionHandler } from "@arvid/core/hooks/useEventStream";
export { useAudioRecord } from "@arvid/core/hooks/useAudioRecord";
export { useTranscriptSave } from "@arvid/core/hooks/useTranscriptSave";
export { useTranslationSave } from "@arvid/core/hooks/useTranslationSave";
export { useSummarySave } from "@arvid/core/hooks/useSummarySave";
export { createJob, putToSignedUrl, startJob, getJobStatus, fetchJobResultText } from "@arvid/core/lib/batch-jobs";
export type { JobStatus as BatchJobStatus } from "@arvid/core/lib/batch-jobs";
