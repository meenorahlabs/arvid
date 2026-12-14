// The foot of the Add page, always in view: what it costs, what is still missing, Discard and Add.
import { Button } from "@/components/ui/button";
import { useShell } from "@/shell/services";
import { MAX_DESCRIBED_PHOTOS, type Offer } from "../lib/addedInput";
import { priceOf, type Draft } from "../lib/addDraft";

export const MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

export function AddFoot({ draft, language, coming, offer, saving, onDiscard, onAdd }: {
  draft: Draft;
  /** The language pressed, or `null`: Add waits for one. */
  language: string | null;
  /** Photos still being taken in: the price counts them, and Add waits for them. */
  coming: number;
  /** Not offered any more: Add still saves the file, and no price is shown. */
  offer: Offer;
  saving: boolean;
  onDiscard: () => void;
  onAdd: () => void;
}) {
  const { t, locale } = useShell();
  const number = new Intl.NumberFormat(locale);
  const { minutes, credits } = offer.offered ? priceOf(draft, offer, coming) : { minutes: null, credits: null };
  const photos = offer.offered && offer.photo > 0 ? Math.min(draft.photos.length, MAX_DESCRIBED_PHOTOS) : 0;
  return (
    <footer className="flex flex-none items-center gap-2 border-t border-border bg-card px-6 pb-[13px] pt-[11px]">
      <div className="min-w-0 flex-1">
        {offer.offered && <p>
          <b className="mr-2 text-[15px] font-medium">
            {credits === null ? (photos ? t("capture.add.aMinutePhotos", { c: number.format(offer.minute), n: number.format(photos * offer.photo) }) : t("capture.add.aMinute", { c: number.format(offer.minute) })) : t("capture.add.about", { n: number.format(credits) })}
          </b>
          <span className="text-[12.5px] text-muted-foreground">
            {credits === null ? t("capture.add.noLengthWhy") : t("capture.add.perMinute", { m: number.format(minutes ?? 0), c: number.format(offer.minute) })}
            {credits !== null && photos > 0 && `, ${photos === 1 ? t("capture.add.perPhoto", { c: number.format(offer.photo) }) : t("capture.add.perPhotos", { n: photos, c: number.format(offer.photo) })}`}
          </span>
        </p>}
        <span className="text-[12.5px] text-muted-foreground">{t("capture.add.after")}</span>
      </div>
      {language === null && <span id="add-language-hint" className="mr-1 flex-none text-[12.5px] text-muted-foreground">{t("capture.add.pickLanguage")}</span>}
      <Button type="button" variant="ghost" disabled={saving} onClick={onDiscard}>{t("capture.add.discard")}</Button>
      <Button type="button" disabled={saving || coming > 0 || language === null} aria-describedby={language === null ? "add-language-hint" : undefined} title={MAC ? "⌘↩" : "Ctrl+Enter"} className="h-9 min-w-[104px] text-[14.5px]" onClick={onAdd}>
        {saving ? t("capture.add.saving") : t("capture.add.add")}
      </Button>
    </footer>
  );
}
