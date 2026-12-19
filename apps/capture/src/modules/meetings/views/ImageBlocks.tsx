// The Images section: each line of visual.txt as its own block, with its heading (time · file name) and a divider before
// every block but the first. Every part is a text node; a hit marks every part of its block, never the heading.
// With `pictures`, a block that names a file gets a frame beside its text: the picture is read when the block comes near
// the view (once while it stays near), shown as a blob URL, and let go when the block is far again or the page closes.
import { Fragment, useEffect, useRef, useState } from "react";
import { ImageIcon } from "lucide-react";
import type { MessageKey, Translate } from "@/shell/services";
import { parseVisualLine, type VisualBlock } from "../lib/visualLine";
import { pictureMime } from "../lib/pictures";
import type { NearWatch } from "../lib/near";
import type { Preview, ShrinkQueue, Size } from "../lib/shrink";
import type { Lines } from "../lib/types";
import { PictureView } from "./PictureView";
import { photoWord } from "../lib/format";

export interface PictureDeps {
  read: (id: string, name: string) => Promise<Uint8Array | null>;
  readPreview: (id: string, name: string) => Promise<Uint8Array | null>;
  watch: NearWatch;
  shrink: ShrinkQueue;
  /** The words of a frame whose picture cannot be read; the person's own reader leaves it out. */
  missingKey?: MessageKey;
}

const LINE = "text-sm leading-6 text-foreground";
const WAITING = "text-sm leading-6 text-muted-foreground";
/** What the describer writes for a photo it has not described yet. */
const PENDING = "(description pending)";
const MARKED = "border-l-2 border-primary bg-primary/10 pl-2";
// One fixed box whatever it holds, so a read never moves the text.
const FRAME = "flex h-28 w-42 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/70 bg-muted";
const OPEN =
  "flex size-full cursor-zoom-in items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function Block({ id, n, b, on, pictures, t, waiting = false }: { id: string; n: number; b: VisualBlock; on: boolean; pictures?: PictureDeps; t: Translate; waiting?: boolean }) {
  const name = pictures ? b.name : null;
  const el = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [full, setFull] = useState(false);
  const [fullUrl, setFullUrl] = useState<string | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const refocus = useRef(false);
  // What the watch callbacks read: the URLs made and not yet revoked (the preview's, the full view's own), the reads that
  // are waiting (their numbers), the queue's drop for the preview's job, the original's size when the preview is a copy,
  // whether the block is near, and whether its picture is at full size.
  const held = useRef<{
    url: string | null; fullUrl: string | null; waiting: number | null; fullWaiting: number | null; reads: number;
    fullReads: number; drop: () => void; size: Size | null; near: boolean; full: boolean; missing: boolean;
  }>({
    url: null, fullUrl: null, waiting: null, fullWaiting: null, reads: 0, fullReads: 0, drop: () => {}, size: null,
    near: false, full: false, missing: false,
  });

  const letGo = () => {
    const h = held.current;
    if (h.url !== null) URL.revokeObjectURL(h.url);
    h.url = null;
    h.size = null;
    setUrl(null);
    setSize(null);
  };
  const letGoFull = () => {
    const h = held.current;
    if (h.fullUrl !== null) URL.revokeObjectURL(h.fullUrl);
    h.fullUrl = null;
    setFullUrl(null);
  };

  useEffect(() => {
    if (!pictures || name === null) return;
    const h = held.current;
    const answer = (mine: number, preview: Preview | null) => {
      if (h.waiting !== mine) return;
      h.waiting = null;
      if (preview === null) {
        h.missing = true;
        setMissing(true);
        return;
      }
      h.url = URL.createObjectURL(preview.blob);
      h.size = preview.size;
      setUrl(h.url);
      setSize(h.size);
    };
    const stop = pictures.watch(el.current!, (near) => {
      h.near = near;
      if (near) {
        if (h.url !== null || h.missing || h.waiting !== null) return;
        const mine = ++h.reads;
        h.waiting = mine;
        h.drop = pictures.shrink.add(() => pictures.readPreview(id, name), pictureMime(name), (preview) => answer(mine, preview));
        return;
      }
      h.waiting = null;
      h.drop();
      h.missing = false;
      setMissing(false);
      if (!h.full) letGo();
    });
    return () => {
      stop();
      h.drop();
      h.waiting = null;
      h.fullWaiting = null;
      letGo();
      letGoFull();
      h.missing = false;
      setMissing(false);
    };
  }, [pictures, id, name]);

  const close = () => {
    const h = held.current;
    h.full = false;
    h.fullWaiting = null;
    setFull(false);
    letGoFull();
    if (!h.near) letGo();
    refocus.current = true;
  };
  // The focus goes back only once the full view is gone and its cleanup has made the page behind it live again: a real
  // engine ignores focus() inside an inert part.
  useEffect(() => {
    if (full || !refocus.current) return;
    refocus.current = false;
    opener.current?.focus();
  }, [full]);
  const show = () => {
    const h = held.current;
    h.full = true;
    setFull(true);
    if (!pictures || name === null) return;
    const mine = ++h.fullReads;
    h.fullWaiting = mine;
    const answer = (bytes: Uint8Array | null) => {
      if (h.fullWaiting !== mine || !h.full) return;
      h.fullWaiting = null;
      if (bytes === null) return;
      h.fullUrl = URL.createObjectURL(new Blob([bytes], { type: pictureMime(name) }));
      setFullUrl(h.fullUrl);
    };
    pictures.read(id, name).then(answer, () => answer(null));
  };

  const part = (kind: string, text: string, cls: string, key: string) => (
    <p key={key} data-part={kind} className={`${cls} ${on ? MARKED : ""}`}>
      {on ? <mark className="bg-transparent text-inherit">{text}</mark> : text}
    </p>
  );
  const text = (
    <>
      {b.time !== null && (
        <h4 className="mb-1 text-xs leading-4 text-muted-foreground">{`${b.time} · ${pictureN(b.name, t)}`}</h4>
      )}
      {b.lead !== null && part("lead", b.lead, `${waiting ? WAITING : LINE} ${b.text.length > 0 ? "mb-1.5" : ""}`, "lead")}
      {b.text.map((x, k) => part("text", x, LINE, `t${k}`))}
      {b.look !== null && part("look", b.look, "mt-2 text-[13px] leading-5 text-muted-foreground", "look")}
    </>
  );
  if (name === null) return <div data-line={n}>{text}</div>;
  const state = url !== null ? "shown" : missing ? "missing" : "empty";
  return (
    <div ref={el} data-line={n} className="flex items-start gap-4">
      <div className="min-w-0 flex-1">{text}</div>
      <div data-preview={state} className={FRAME}>
        {url !== null ? (
          <button ref={opener} type="button" onClick={show} aria-label={t("meetings.page.pictureOpen", { name })} className={OPEN}>
            <img src={url} alt="" decoding="async" className="max-h-full max-w-full object-contain" />
          </button>
        ) : missing ? (
          <p className="p-2 text-center text-xs leading-4 text-muted-foreground">{t(pictures?.missingKey ?? "meetings.page.pictureMissing")}</p>
        ) : (
          <ImageIcon aria-hidden="true" className="size-6 text-muted-foreground/40" />
        )}
      </div>
      {full && url !== null && <PictureView name={name} alt={waiting ? name : b.lead ?? name} url={fullUrl ?? url} size={size} onClose={close} t={t} />}
    </div>
  );
}

/** `pending` is for a meeting whose descriptions are still being written: a photo without its description says this word
 *  in its place, or nothing when it is empty. Without it every line is shown as written. */
export function ImageBlocks({ id, lines, hit, t, pictures, pending }: {
  id: string; lines: Lines; hit: { from: number; to: number } | null; t: Translate; pictures?: PictureDeps; pending?: string;
}) {
  return (
    <>
      {lines.lines.map((line, i) => {
        const n = lines.from + i;
        const on = hit !== null && n >= hit.from && n <= hit.to;
        const block = parseVisualLine(line);
        const waiting = pending !== undefined && block.lead === PENDING;
        return (
          <Fragment key={n}>
            {i > 0 && <hr className="my-3.5 border-0 border-t border-border/70" />}
            <Block id={id} n={n} b={waiting ? { ...block, lead: pending === "" ? null : pending ?? null } : block} on={on} pictures={pictures} t={t} waiting={waiting} />
          </Fragment>
        );
      })}
    </>
  );
}

/** "Photo 3", from the file's number; the file's name is never shown. */
function pictureN(name: string | null, t: Translate): string {
  return photoWord(t("meetings.file.photo"), name);
}
