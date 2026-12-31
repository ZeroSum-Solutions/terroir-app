"use client";

import { useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { PriceRow } from "@/domains/pilot/reviews/port";
import { AskFirst } from "../feed/ask-first";
import { priceWords } from "../market/market-words";
import { OK_NOTICE } from "../people/form-parts";
import { useFocusTrail } from "../people/use-focus-trail";
import { ReportButton } from "../safety/report-button";
import { CARD } from "../setup/setup-api";
import type { WinePanelProps } from "../shell/wine-panels";
import { ListEnd } from "./list-end";
import { PriceForm } from "./price-form";
import { countOf, dateWords, PRICES_ARE, rangeWords, vintageLabel } from "./reviews-words";
import styles from "./reviews.module.css";
import { useReviews, useReviewsCommand, type ReviewsSender } from "./use-reviews";
import { goOnAtRow, SignInFor } from "./wine-reviews";

/** What members paid: a range for each vintage and currency, then each price. */
export function WinePrices({ wineId, editionId, accountId }: WinePanelProps) {
  const id = useId(), rows = useRef<HTMLUListElement>(null), status = useRef<HTMLDivElement>(null), trail = useFocusTrail();
  const list = useReviews({ view: "prices", wineId, ...(editionId === null ? {} : { editionId }) }, accountId);
  const sender = useReviewsCommand(accountId ?? "");
  const [adding, setAdding] = useState<{ editionId: string | null } | null>(null);
  const [told, setTold] = useState<string | null>(null);
  const { body } = list;
  if (!list.isShown) return null;
  // Said outside the list of each price, which may be closed.
  const allFailed = list.problem?.task === "all";

  async function saved(words: string) {
    await list.again();
    setAdding(null);
    setTold(words);
    requestAnimationFrame(() => status.current?.focus({ preventScroll: true }));
  }
  return (
    <section aria-labelledby={id} tabIndex={-1} {...trail} className={`${CARD} grid justify-items-start gap-md outline-none`}>
      <h2 id={id} className="font-serif text-heading-sm font-bold">Prices</h2>
      {body ? (
        <>
          {body.ranges.length > 0 ? (
            <ul aria-label="Price ranges" className="w-full">
              {body.ranges.map((range) => (
                <li key={`${range.editionId} ${range.currency}`} className={styles.priceRow}>
                  <span className="text-control font-medium">{vintageLabel(range.vintage)}</span>
                  <span className="text-control"><span className={styles.figure}>{rangeWords(range)}</span> <span className="text-ink-soft">({countOf(range.count, "price", "prices")})</span></span>
                </li>
              ))}
            </ul>
          ) : <p className="text-control text-ink-soft">{body.rows.length > 0 ? "No prices from the last two years." : "No prices yet."}</p>}
          <p className="text-body-sm text-ink-soft">{PRICES_ARE}</p>
        </>
      ) : list.task === "all" ? <p role="status" className="text-control text-ink-soft">Loading prices…</p> : null}
      <div ref={status} tabIndex={-1} role="status" className="outline-none empty:hidden">{told ? <p className={OK_NOTICE}>{told}</p> : null}</div>
      {accountId === null ? <SignInFor>Sign in to add a price</SignInFor>
        : adding ? <PriceForm wineId={wineId} editionId={adding.editionId} isElsewhere={adding.editionId !== editionId} sender={sender} onSaved={() => void saved("Your price is saved.")} onClose={() => setAdding(null)} />
          : body ? <PressButton onClick={() => { setTold(null); setAdding({ editionId }); }}>Add a price</PressButton> : null}
      {body && body.rows.length > 0 ? (
        <details className="w-full" open={body.rows.some(({ own }) => own) || undefined}>
          <summary className="min-h-11 cursor-pointer py-2.5 text-control font-medium focus-ring">Each price</summary>
          <ul ref={rows}>
            {body.rows.map((price) => (
              <li key={price.priceId} tabIndex={-1} className="border-t border-rule py-sm outline-none">
                <PriceEntry price={price} accountId={accountId} sender={sender} onDeleted={() => saved("Your price is deleted.")} onUnknown={() => void list.again()} />
              </li>
            ))}
          </ul>
          {allFailed ? null : <ListEnd list={list} hasMore={body.next !== null} words="Show more prices" onMore={() => goOnAtRow(rows.current, body.rows.length)} />}
        </details>
      ) : null}
      {allFailed ? <ListEnd list={list} hasMore={false} words="" onMore={() => {}} /> : null}
    </section>
  );
}

function PriceEntry({ price: { priceId, vintage, price, shop, seenOn, own }, accountId, sender, onDeleted, onUnknown }: {
  price: PriceRow; accountId: string | null; sender: ReviewsSender; onDeleted: () => Promise<void>; onUnknown: () => void;
}) {
  const slot = `delete:${priceId}`, words = priceWords(price);
  return (
    <div className="grid justify-items-start gap-xs text-control">
      <p><span className={styles.figure}>{words}</span>, {vintageLabel(vintage).toLowerCase()}</p>
      <p className="text-ink-soft wrap-anywhere"><bdi>{shop}</bdi>, {dateWords(seenOn)}</p>
      {own ? (
        <AskFirst name="Delete" label={`Delete your price of ${words}`} ask="You added this price. It goes for everybody, and that can't be undone." yes="Delete it" keep="Keep it" busy={sender.busy} sending={sender.sending === slot}
          onYes={async () => {
            const outcome = await sender.send(slot, { kind: "delete_price", priceId });
            if (outcome?.ok) await onDeleted(); else if (outcome?.maybe) onUnknown();
            return outcome;
          }} />
      ) : <ReportButton item={{ kind: "wine_price", id: priceId }} accountId={accountId} />}
    </div>
  );
}
