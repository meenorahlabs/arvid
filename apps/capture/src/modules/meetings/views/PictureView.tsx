// A picture at full size over the whole window. Esc, a click anywhere in it and Close all close it; the focus moves to
// Close on opening, and the opener puts it back.
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { Translate } from "@/shell/services";
import type { Size } from "../lib/shrink";

export function PictureView({ name, alt, url, size, onClose, t }: {
  name: string; alt: string; url: string; size: Size | null; onClose: () => void; t: Translate;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const done = useRef(onClose);
  done.current = onClose;
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") done.current();
      else if (e.key === "Tab") {
        e.preventDefault();
        close.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    // The page behind is inert and does not scroll while the view is open; each change is undone exactly.
    const inerted = [...document.body.children].filter((el) => el !== view.current && !el.hasAttribute("inert"));
    for (const el of inerted) el.setAttribute("inert", "");
    const root = document.documentElement.style;
    const overflow = root.overflow;
    root.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      for (const el of inerted) el.removeAttribute("inert");
      root.overflow = overflow;
    };
  }, []);
  return createPortal(
    <div
      ref={view}
      role="dialog"
      aria-modal="true"
      aria-label={name}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgb(20_18_16/0.86)] p-12"
    >
      <span className="absolute left-5 top-4 font-mono text-xs text-white/80">{name}</span>
      <button
        ref={close}
        type="button"
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        className="absolute right-5 top-3 rounded-md border border-white/40 px-3 py-1.5 text-sm text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {t("meetings.page.pictureClose")}
      </button>
      <img
        src={url}
        alt={alt}
        decoding="async"
        className="max-h-full max-w-full object-contain shadow-2xl"
        style={
          size === null
            ? undefined
            : {
                width: "100%",
                maxWidth: `min(${size.width}px, 100%, calc((100vh - 6rem) * ${size.width / size.height}))`,
                aspectRatio: `${size.width} / ${size.height}`,
              }
        }
      />
    </div>,
    document.body,
  );
}
