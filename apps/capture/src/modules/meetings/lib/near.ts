// What "near the view" is for a block: within about one screen above or below the view (the near edge), and far again
// only beyond about two screens (the far edge), so a block between the edges keeps what it has. The page scrolls the
// document, or a part of it marked `data-near-root` (the page's own scroll part), so the view is the observer's own root or
// that part. The constructor is looked up when a block is watched, never at import.
export const NEAR_MARGIN = "100% 0px";
export const FAR_MARGIN = "200% 0px";

export type NearWatch = (el: Element, onChange: (near: boolean) => void) => () => void;

export function observeNear(getObserver: () => typeof IntersectionObserver | undefined = () => globalThis.IntersectionObserver): NearWatch {
  return (el, onChange) => {
    const Observer = getObserver();
    if (!Observer) return () => {};
    let on = true;
    const edge = (rootMargin: string, told: (intersecting: boolean) => void) => {
      const o = new Observer((entries) => {
        if (!on) return;
        for (const e of entries) if (e.target === el) told(e.isIntersecting);
      }, { rootMargin, root: el.closest("[data-near-root]") });
      o.observe(el);
      return o;
    };
    const near = edge(NEAR_MARGIN, (inside) => { if (inside) onChange(true); });
    const far = edge(FAR_MARGIN, (inside) => { if (!inside) onChange(false); });
    return () => {
      on = false;
      near.disconnect();
      far.disconnect();
    };
  };
}
