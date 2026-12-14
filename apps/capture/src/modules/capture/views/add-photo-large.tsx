// One photo shown large over the Add page: the name and "3 of 6", Remove and Close, arrows to the others. The keys: arrows
// step, Escape closes, Delete and Backspace remove. The picture fits the window with its buttons, whatever its size.
import { useEffect, useRef } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useShell } from "@/shell/services";
import type { DraftPhoto } from "../lib/addDraft";

const wb = "rounded border border-white/40 bg-transparent px-3 py-[5px] text-white hover:bg-white/10";
const arrow = "grid size-10 flex-none place-items-center rounded-full border border-white/40 bg-transparent text-white hover:bg-white/10";

export function AddPhotoLarge({ photos, id, onShow, onClose, onRemove }: {
  photos: DraftPhoto[];
  id: number;
  onShow: (id: number) => void;
  onClose: () => void;
  onRemove: (id: number) => void;
}) {
  const { t } = useShell();
  const root = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const at = photos.findIndex((p) => p.id === id);
  const photo = photos[at];
  const many = photos.length > 1;
  const step = (n: number) => onShow(photos[(at + n + photos.length) % photos.length].id);
  const latest = useRef({ step, onClose, onRemove, many, id });
  latest.current = { step, onClose, onRemove, many, id };

  useEffect(() => { closeButton.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const l = latest.current;
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if (e.key === "Escape") { e.preventDefault(); l.onClose(); }
      else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && l.many) { e.preventDefault(); l.step(e.key === "ArrowRight" ? 1 : -1); }
      else if ((e.key === "Delete" || e.key === "Backspace") && !typing) { e.preventDefault(); l.onRemove(l.id); }
      else if (e.key === "Tab") {
        // The cursor stays among the dialog's own buttons.
        const items = [...(root.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (!root.current?.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  if (!photo) return null;
  return (
    <div ref={root} role="dialog" aria-modal="true" aria-label={photo.name} className="fixed inset-0 z-50 grid grid-rows-[auto_minmax(0,1fr)] bg-[#14120ce6] text-white">
      <header className="flex items-center gap-2 px-5 py-3">
        <span className="mr-auto font-mono text-xs text-white/85">
          {photo.name}{many && <>&ensp;{t("capture.add.ofN", { i: at + 1, n: photos.length })}</>}
        </span>
        <button type="button" className={wb} onClick={() => onRemove(photo.id)}>{t("capture.add.remove")}</button>
        <button ref={closeButton} type="button" className={wb} onClick={onClose}>{t("capture.add.close")}</button>
      </header>
      <div
        className="flex min-h-0 items-center justify-center gap-4 px-5 pb-7 pt-1"
        onClick={(e) => { if ((e.target as HTMLElement).tagName !== "IMG" && !(e.target as HTMLElement).closest("button")) onClose(); }}
      >
        {many && <button type="button" className={arrow} aria-label={t("capture.add.previous")} onClick={() => step(-1)}><ChevronLeftIcon className="size-5" /></button>}
        <img src={photo.url} alt={photo.name} className="h-full max-h-full min-w-0 flex-1 object-contain" />
        {many && <button type="button" className={arrow} aria-label={t("capture.add.next")} onClick={() => step(1)}><ChevronRightIcon className="size-5" /></button>}
      </div>
    </div>
  );
}
