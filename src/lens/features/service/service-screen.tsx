"use client";

import { useState } from "react";
import type { CardOf } from "@/lens/core/cards";
import { stockAt } from "@/lens/core/compose";
import { openBottles } from "@/lens/core/selectors";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { CardRenderer } from "@/lens/ui/card-renderer";
import { Button } from "@/lens/ui/kit";
import { OpenBottleCardView, ServiceTime } from "./cards";

type Proposal = CardOf<"service.record">;

function focusProposal(node: HTMLDivElement | null) {
  node?.focus();
}

export function ServiceScreen() {
  const { state } = useDemoStore();
  const [request, setRequest] = useState<{ proposal: Proposal; sequence: number }>();
  const propose = (proposal: Proposal) => setRequest((previous) => ({ proposal, sequence: (previous?.sequence ?? 0) + 1 }));
  const bottles = openBottles(state);
  const sealedByPlace = Map.groupBy(state.venue.lots.filter((lot) => lot.packageCount > 0), (lot) => lot.custodyLocationId);
  const tonight = state.log.filter((op) => !op.undone && (op.kind === "open" || op.kind === "pour")).slice(-5).reverse();

  return (
    <section data-testid="service-screen" aria-labelledby="service-heading" className="grid min-w-0 gap-md">
      <h1 id="service-heading" className="font-display text-heading-sm">Service</h1>
      {request ? (
        <div key={request.sequence} tabIndex={-1} ref={focusProposal} className="min-w-0 scroll-mt-20 focus-ring">
          <CardRenderer card={request.proposal} />
        </div>
      ) : null}

      <section aria-labelledby="service-open">
        <h2 id="service-open" className="font-display text-subheading">Open now</h2>
        {bottles.length === 0 ? <p className="mt-xs text-body text-ink-soft">No bottles are open.</p> : (
          <ul className="mt-xs grid gap-sm">
            {bottles.map(({ bottle }) => (
              <li key={bottle.bottleId} data-testid={`bottle-${bottle.bottleId}`} className="min-w-0">
                <OpenBottleCardView card={{ id: `service-bottle-${bottle.bottleId}`, kind: "open-bottle", bottleId: bottle.bottleId,
                  source: { kind: "stock", at: stockAt(state) } }} onPour={propose} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="service-sealed">
        <h2 id="service-sealed" className="font-display text-subheading">Sealed</h2>
        {sealedByPlace.size === 0 ? <p className="mt-xs text-body text-ink-soft">No sealed bottles.</p> : null}
        {[...sealedByPlace].map(([placeId, lots]) => (
          <section key={placeId} className="mt-sm rounded-card card-surface p-md" aria-labelledby={`sealed-${placeId}`}>
            <h3 id={`sealed-${placeId}`} className="font-display text-body-lg text-mark">{lots[0].locationLabel}</h3>
            <ul className="mt-xs divide-y divide-rule">
              {lots.map((lot) => (
                <li key={lot.lotId} className="flex flex-wrap items-center justify-between gap-xs py-xs">
                  <div className="min-w-0">
                    <h4 className="font-display text-body-lg">{lot.identity.wineName}</h4>
                    <p className="text-body-sm text-ink-soft"><span className="font-figure tabular">{lot.packageCount}</span> sealed</p>
                  </div>
                  <Button aria-label={`Open bottle of ${lot.identity.wineName}`} onClick={() => propose({
                    id: `open-${lot.lotId}-${placeId}`, kind: "service.record", action: "open", lotId: lot.lotId, placeId,
                    bottleId: null, ml: 0, expectedVersion: 0,
                    source: { kind: "suggested", why: "You chose this wine and place." },
                  })}>Open bottle</Button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </section>

      <section aria-labelledby="service-tonight">
        <h2 id="service-tonight" className="font-display text-subheading">Tonight</h2>
        {tonight.length === 0 ? <p className="mt-xs text-body text-ink-soft">No service changes yet.</p> : (
          <ol className="mt-xs divide-y divide-rule rounded-card card-surface px-md">
            {tonight.map((op) => (
              <li key={op.operationId} className="flex items-baseline justify-between gap-sm py-sm text-body-sm">
                <span className="min-w-0">{op.summary}</span>
                <span className="shrink-0 text-ink-soft"><ServiceTime at={op.at} /></span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}
