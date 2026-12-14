// The photos of the Add page: the column on the right (small pictures, Undo, what could not be opened, and how to add more),
// and the cover that says "drop to add" while files are held over the window.
import { useEffect, useRef, useState } from "react";
import { ImageIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useShell } from "@/shell/services";
import type { DraftPhoto } from "../lib/addDraft";
import { MAC } from "./add-foot";

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Whether files are held over the window right now. The drop itself is taken elsewhere; this only draws the cover. */
export function useHeldOver(): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent) => !!e.dataTransfer?.types?.includes("Files");
    const enter = (e: DragEvent) => { if (files(e)) { depth += 1; setOver(true); } };
    const leave = (e: DragEvent) => { if (files(e) && --depth <= 0) { depth = 0; setOver(false); } };
    const end = () => { depth = 0; setOver(false); };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", end);
    window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", end);
      window.removeEventListener("dragend", end);
    };
  }, []);
  return over;
}

export function DropCover() {
  const { t } = useShell();
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 grid place-items-center bg-background/80">
      <div className="rounded-lg border-[1.5px] border-primary bg-card px-[34px] py-[22px] text-center shadow-[0_12px_32px_-12px_rgb(0_0_0/0.3)]">
        <b className="block font-display text-[22px] font-medium">{t("capture.add.coverTitle")}</b>
        <span className="text-muted-foreground">{t("capture.add.coverText")}</span>
      </div>
    </div>
  );
}

export function AddPhotos({ photos, coming, undone, bad, disabled, onOpen, onRemove, onUndo, onChoose }: {
  photos: DraftPhoto[];
  /** Photos still being taken in: they show as empty places. */
  coming: number;
  undone: DraftPhoto | null;
  bad: string | null;
  disabled: boolean;
  onOpen: (id: number) => void;
  onRemove: (id: number) => void;
  onUndo: () => void;
  onChoose: () => void;
}) {
  const { t } = useShell();
  const how = t("capture.add.photosHow", { k: MAC ? "⌘V" : "Ctrl+V" });
  const root = useRef<HTMLElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  // After a removal the cursor goes to Undo, and after Undo back to the picture that came back.
  const [back, setBack] = useState<number | null>(null);
  const undoId = undone?.id ?? null;
  const lastUndo = useRef<number | null>(null);
  useEffect(() => {
    if (undoId !== null && undoId !== lastUndo.current) undoButton.current?.focus();
    lastUndo.current = undoId;
  }, [undoId]);
  useEffect(() => {
    if (back === null) return;
    root.current?.querySelector<HTMLElement>(`[data-photo="${back}"]`)?.focus();
    setBack(null);
  }, [back, photos]);
  const keys = (id: number) => (e: React.KeyboardEvent) => {
    if (e.key !== "Delete" && e.key !== "Backspace") return;
    e.preventDefault();
    onRemove(id);
  };
  return (
    <section ref={root} aria-label={t("capture.add.photos")} className="flex min-h-0 min-w-0 flex-col">
      <header className="mb-2 flex min-h-7 flex-none items-center gap-2">
        <h3 className="text-sm font-medium">{t("capture.add.photos")}</h3>
        {photos.length + coming > 0 && (
          <>
            <span className="text-muted-foreground">{photos.length + coming}</span>
            <Button type="button" variant="outline" size="sm" className="ml-auto" disabled={disabled} onClick={onChoose}>{t("capture.add.addPhotos")}</Button>
          </>
        )}
      </header>
      {(undone || bad) && (
        <div className="mb-2 flex flex-none flex-col gap-1 text-[12.5px]" role="status">
          {undone && (
            <p className="flex items-baseline gap-2.5">
              {t("capture.add.removed")}
              <button
                ref={undoButton}
                type="button"
                disabled={disabled}
                className="underline underline-offset-2 hover:text-primary"
                onClick={() => { onUndo(); setBack(undone.id); }}
              >
                {t("capture.add.undo")}
              </button>
            </p>
          )}
          {bad && <p className="text-warning">{t("capture.add.badPhoto", { name: bad })}</p>}
        </div>
      )}
      {photos.length + coming > 0 ? (
        <div className="-m-1 min-h-0 overflow-y-auto p-1">
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-x-2.5 gap-y-3">
            {photos.map((p) => (
              <li key={p.id} className="relative min-w-0">
                <button
                  type="button"
                  data-photo={p.id}
                  aria-label={t("capture.add.openPhoto", { name: p.name })}
                  disabled={disabled}
                  onClick={() => onOpen(p.id)}
                  onKeyDown={keys(p.id)}
                  className="block aspect-[4/3] w-full cursor-zoom-in overflow-hidden rounded border border-border bg-muted p-0"
                >
                  <img src={p.url} alt="" decoding="async" className="block size-full object-cover" />
                </button>
                <button
                  type="button"
                  aria-label={t("capture.add.removePhoto", { name: p.name })}
                  title={t("capture.add.remove")}
                  disabled={disabled}
                  onClick={() => onRemove(p.id)}
                  className="absolute right-[5px] top-[5px] grid size-6 place-items-center rounded-full bg-[#14120cb8] text-white hover:bg-[#14120cf2]"
                >
                  <XIcon className="size-[13px]" />
                </button>
                <span className="mt-0.5 block truncate font-mono text-[11px] leading-normal text-muted-foreground">{p.takenAt ? clock(p.takenAt) : p.name}</span>
              </li>
            ))}
            {Array.from({ length: coming }, (_, i) => (
              <li key={`coming-${i}`} aria-hidden="true" className="min-w-0">
                <div className="aspect-[4/3] w-full animate-pulse rounded border border-border bg-muted" />
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">{how}</p>
        </div>
      ) : (
        <div className="rounded-md border-[1.5px] border-dashed border-input px-[18px] py-5 text-center text-[12.5px] text-muted-foreground">
          <ImageIcon className="mx-auto mb-1.5 size-[22px]" strokeWidth={1.5} />
          <p>{how}</p>
          <Button type="button" variant="outline" size="sm" className="mt-3 text-foreground" disabled={disabled} onClick={onChoose}>{t("capture.add.choosePhotos")}</Button>
        </div>
      )}
    </section>
  );
}
