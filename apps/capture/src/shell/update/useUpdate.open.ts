// The open build's update check: no gateway and no token. Rust sees the empty
// base URL and uses the build's own static feed (plugins.updater.endpoints), or
// answers "no update feed in this build" when there is none. Same exports as
// useUpdate.ts, which this file replaces in the open copy.
import type { ShellDiagnostic } from "../services";
import { useUpdateWith } from "./useUpdateCore";

export {
  CHECK_UPDATE_COMMAND,
  APPLY_UPDATE_COMMAND,
  UPDATE_PROGRESS_EVENT,
  FIRST_CHECK_DELAY_MS,
  CHECK_INTERVAL_MS,
} from "./useUpdateCore";
export type { UpdateInfo, UpdateProgress, UpdateState } from "./useUpdateCore";

export function useUpdate(p: {
  baseUrl: string;
  token: string;
  report: (diagnostic: ShellDiagnostic) => void;
}) {
  return useUpdateWith({ ...p, baseUrl: "", token: "", enabled: true });
}
