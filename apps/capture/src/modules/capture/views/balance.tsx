// The meeting screen's line for an Arvid account meeting: "142 minutes · 80
// photos left" under the meters. The minutes are the creation answer's, less
// the whole minutes the meeting has run since; the line re-reads the clock on
// its own at least once a minute. At 0 photos the sentence is "You've used your
// photos." with a "Buy more photos" button. On an account meeting with credits
// the line opens with the running credit figure ("2,170 credits left · about
// 217 min"; below 0 "−120 credits"). The minutes are help only at one minute's
// worth or more; below that the line says how long recording goes on ("up to
// 60 min more", or "recording stops now" inside the last minute before the
// limit) with "Top up" beside it. An account that has never paid (limit 0)
// with 1 credit or more but under one minute's worth reads the credits alone,
// with "Top up" beside it. On a meeting another account pays for (the block has
// a `payer`) the line opens with "Paid by {name} · " and never offers "Top up".
// No figures, no line.
import { useEffect, useState } from "react";
import { cn } from "@arvid/core/lib/utils";
import { useShell } from "@/shell/services";
import { Button } from "@/components/ui/button";
import { creditsFigure, formatCredits, minutesMore, minutesShown, type CreditFigures } from "../lib/credits";

export interface BalanceFigures {
  balanceMin: number;
  /** The moment the creation answer was read (the app's clock). */
  at: number;
  photos: number;
  /** Present on an account meeting whose creation answer carried credits: the line then reads credits. */
  credits?: CreditFigures;
}

const MINUTE = 60_000;

/** The creation answer's minutes less the whole minutes elapsed since `at`, never below 0. */
export function minutesLeft(balanceMin: number, at: number, now: number): number {
  return Math.max(0, balanceMin - Math.floor(Math.max(0, now - at) / MINUTE));
}

export function BalanceLine({ balance, onBuyPhotos, className }: {
  balance: BalanceFigures | null;
  onBuyPhotos?: () => void;
  /** Takes the place of the top padding (`pt-2`) when given, also as "". */
  className?: string;
}) {
  const { t, locale } = useShell();
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!balance) return;
    const id = setInterval(() => setTick((n) => n + 1), MINUTE);
    return () => clearInterval(id);
  }, [balance !== null]);
  if (!balance) return null;

  if (balance.credits) {
    const c = balance.credits;
    const figure = creditsFigure(c, balance.at, Date.now());
    const left = figure >= c.minute;
    const credits = formatCredits(figure, locale);
    const moreMin = minutesMore(figure, c.limit, c.minute);
    const head =
      figure === 1 ? t("capture.balance.creditsLeftOne")
      : figure >= 0 ? t("capture.balance.creditsLeft", { credits })
      : figure === -1 ? t("capture.balance.creditsMinusOne")
      : t("capture.balance.creditsMinus", { credits });
    const tail =
      left ? t("capture.balance.creditsAbout", { minutes: formatCredits(minutesShown(figure, c.minute), locale) })
      : moreMin >= 1 ? t("capture.balance.creditsGoesOn", { more: formatCredits(moreMin, locale) })
      : t("capture.balance.creditsStopsNow");
    // A never-paid account (limit 0) under one minute's worth reads its credits alone.
    const own = c.limit === 0 && figure >= 1 && figure < c.minute ? head : `${head} · ${tail}`;
    const words = c.payer === undefined ? own : `${t("capture.balance.paidBy", { name: c.payer })} · ${own}`;
    return (
      <p className={cn("flex flex-wrap items-center gap-x-3 font-mono text-xs text-muted-foreground", className ?? "pt-2")}>
        <span>{words}</span>
        {!left && c.payer === undefined && onBuyPhotos && (
          <Button type="button" variant="link" size="xs" className="h-auto p-0 font-mono text-xs" onClick={() => onBuyPhotos()}>
            {t("capture.balance.buyCredits")}
          </Button>
        )}
      </p>
    );
  }

  const minutes = minutesLeft(balance.balanceMin, balance.at, Date.now());
  const minutesText = minutes === 1 ? t("capture.balance.minutesOne") : t("capture.balance.minutes", { minutes });
  const photosText =
    balance.photos === 0 ? t("capture.visual.photosUsed")
    : balance.photos === 1 ? t("capture.balance.photosLeftOne")
    : t("capture.balance.photosLeft", { photos: balance.photos });
  return (
    <p className={cn("flex flex-wrap items-center gap-x-3 font-mono text-xs text-muted-foreground", className ?? "pt-2")}>
      <span>{`${minutesText} · ${photosText}`}</span>
      {balance.photos === 0 && onBuyPhotos && (
        <Button type="button" variant="link" size="xs" className="h-auto p-0 font-mono text-xs" onClick={() => onBuyPhotos()}>
          {t("capture.visual.buyPhotos")}
        </Button>
      )}
    </p>
  );
}
