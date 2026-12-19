// The open build's twin of pipelineSeam.ts: a meeting goes straight to the AI
// service the person signed in to (the Rust `ai_*` commands, with no server
// relay and no gateway), or to an Arvid account (the core relay hook against the
// account's server), as the setup file says; each Start decides. Every name the
// full twin exports, taken from direct/.
import { useEffect, useRef, useState } from "react";
import type { SettingsSectionId } from "@/shell/contract";
import type { AddedFiles, AddedFilesArgs } from "@/modules/capture/lib/addedTypes";
import { createAddedFiles } from "./direct/addFile/addedFiles";
import { tauriDeps } from "./direct/addFile/tauriDeps";
import { useAccountConnection } from "./direct/useAccountConnection";
import { useAccountStream } from "./direct/useAccountStream";
import { useDirectReady } from "./direct/useDirectReady";

export { makeDescribeImage, resetVisionLatch, visionDisabled } from "./direct/accountDescribe";
export { useAccountFolder } from "./direct/useAccountFolder";
export { useAccountBalance } from "./direct/accountBalance";
export { openAccountBilling } from "./direct/accountBilling";
export { noCreditsToStart, notConnectedToStart, payerRefusedStart } from "./direct/accountStartWords";
export { armOwnCredits, useOwnCreditsHeld } from "./direct/createTap";
export { useAccountStart } from "./direct/accountStart";

/** An account's meeting server and own-cloud Arvid Open both read a screenshot
 *  with the extract prompt, so a waiting screenshot says "reading…". */
export const SCREENSHOTS_READ = true;

/** The section Settings opens on when a meeting cannot start: no sign-in or setup files yet, so Account. */
export const SETTINGS_SECTION: SettingsSectionId = "account";

export const useRelayConnection = useAccountConnection;
export const useEventStream = useAccountStream;
export const usePipelineReady = useDirectReady;

/** Added sound files, written on the Arvid account: one module for the window's life, which asks the session for what it
 *  knows (the version, whether a meeting runs, the trace, a folder that changed) at the moment it needs it. */
export function useAddedFiles(args: AddedFilesArgs): AddedFiles {
  const latest = useRef(args);
  latest.current = args;
  const [files] = useState(() => createAddedFiles(tauriDeps({
    appVersion: () => latest.current.appVersion,
    recording: () => latest.current.recording,
    changed: (folder, done) => latest.current.changed(folder, done),
    onTrace: (type, data) => latest.current.onTrace(type, data),
  })));
  useEffect(() => { files.recordingChanged(); }, [files, args.recording]);
  return files;
}
