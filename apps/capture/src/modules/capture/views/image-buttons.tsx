import { CameraIcon, ScanIcon } from "lucide-react";
import { cn } from "@arvid/core/lib/utils";
import { Button } from "@/components/ui/button";
import type { Translate } from "@/shell/services";

export function ImageButtons({ t, panel = false, disabled, onCamera, onScreenshot, screenshotTitle }: {
  t: Translate;
  panel?: boolean;
  disabled: boolean;
  onCamera: () => void;
  onScreenshot: () => void;
  screenshotTitle?: string;
}) {
  const size = panel ? "h-[34px] flex-1 gap-1 px-0.5" : "h-9";
  return (
    <>
      <Button
        variant="outline"
        className={cn(size, "border-[#b3bbb6] bg-white text-[13px] font-semibold text-[#202c2a] shadow-xs")}
        disabled={disabled}
        onClick={onCamera}
      >
        <CameraIcon className="text-[#12665e]" />
        {t(panel ? "capture.panel.camera" : "capture.visual.camera")}
      </Button>
      <Button
        variant="outline"
        className={cn(size, "bg-white/60 text-[13px]")}
        disabled={disabled}
        onClick={onScreenshot}
        title={screenshotTitle}
      >
        <ScanIcon />
        {t(panel ? "capture.panel.screenshot" : "capture.visual.screenshot")}
      </Button>
    </>
  );
}
