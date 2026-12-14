// "Add a recording", the way in beside Capture's meeting setup and Home's Start meeting. It is there only on an account
// that is offered files, or while something is not added yet, and while no live meeting starts or runs. A dot says that
// something is not added yet.
import { FileHeadphoneIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useShell } from "@/shell/services";
import { useCaptureSession } from "../activity/useCaptureSession";

function AddButton({ size }: { size: "sm" | "default" }) {
  const { t, navigate } = useShell();
  const { addedFiles, addDraft } = useCaptureSession();
  if (!addedFiles || !(addDraft.offer.offered || addDraft.kept) || addDraft.recording) return null;
  return (
    <Button type="button" variant="outline" size={size} onClick={() => navigate({ module: "capture", params: { view: "file" } })}>
      <FileHeadphoneIcon />
      {t("capture.add.title")}
      {addDraft.waiting !== null && (
        <>
          <span aria-hidden="true" className="ml-[3px] size-[7px] rounded-full bg-primary" />
          <span className="sr-only">{t("capture.add.notAdded")}</span>
        </>
      )}
    </Button>
  );
}

/** On Capture, in the header's right-hand block. */
export const AddFileButton = () => <AddButton size="sm" />;
/** On Home, left of the primary action. */
export const AddFileAction = () => <AddButton size="default" />;
