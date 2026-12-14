// The open build's twin of LinkView.tsx: no link import, so the view renders
// nothing. Same props and exports as the full twin.
import type { UploadJob } from "@/modules/capture/lib/uploadJobs";
import type { ImportProvenance } from "@/modules/capture/hooks/useUploadJobs";

/** Whether the build has link import; the full build's file says true. */
export const LINK_IMPORT = false;

export function LinkView(_props: {
  jobs: UploadJob[];
  submit: (
    file: File, targets: string[], sourceLang: string, provenance?: ImportProvenance,
  ) => Promise<boolean>;
  appendJob: (job: UploadJob) => void;
  onImportComplete?: (folderName: string) => void;
}) {
  return null;
}
