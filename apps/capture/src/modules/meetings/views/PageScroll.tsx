// The part of the window a meeting's page scrolls in, so the side menu, the strip and the page's own header stay where
// they are. It takes the focus when the page opens (unless a dialog is open or a field is being typed in), without a ring, so the arrow keys, Page Down and Space scroll at once.
// Pictures on the page are watched against it (`data-near-root`), since it is the view they come near to.
import { useEffect, useRef, type ReactNode } from "react";

export function PageScroll({ children }: { children: ReactNode }) {
  const area = useRef<HTMLDivElement>(null);
  // A page that opens by itself leaves the focus where it is: in an open dialog or in a field being typed in.
  useEffect(() => {
    const now = document.activeElement;
    const typing = now instanceof HTMLElement && (now.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(now.tagName));
    if (typing || document.querySelector('[aria-modal="true"]')) return;
    area.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={area} data-near-root tabIndex={-1} data-testid="page-scroll" className="h-full min-h-0 overflow-y-auto overscroll-contain outline-none">
      {children}
    </div>
  );
}
