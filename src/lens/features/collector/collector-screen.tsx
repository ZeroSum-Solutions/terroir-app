"use client";

import { composeToday } from "@/lens/core/compose";
import { DEMO_YEAR } from "@/lens/core/fixtures";
import { drinkSoon } from "@/lens/core/selectors";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { CardRenderer } from "@/lens/ui/card-renderer";
import { FactChip } from "@/lens/ui/fact-chip";
import { BottleStand } from "@/lens/ui/photo";
import { WindowBadge, WindowLine, WineName } from "./cards";
import { windowStatus } from "./pick-rule";

/** The collector composition from the same card catalogue, with a greeting and a portrait of the first bottle to drink. */
export function CollectorScreen() {
  const { state, now } = useDemoStore();
  const cards = composeToday(state, "collector", now);
  const size = state.collector.bottles.length;
  // Drink first is the most urgent bottle that is ready now. A bottle past its window is listed, never recommended.
  const first = drinkSoon(state, DEMO_YEAR).find((bottle) => windowStatus(bottle.window, DEMO_YEAR) === "ready");
  const hasRows = cards.some((card) => card.id === "stock-rows");
  return (
    <section data-testid="collector-screen" aria-labelledby="collector-heading" className="grid min-w-0 gap-md">
      <header>
        <h1 id="collector-heading" className="font-display text-heading-sm text-ink">{state.collector.ownerLabel}</h1>
        <p data-testid="collector-greeting" className="mt-3xs font-display text-subheading text-ink">
          {size > 0 && hasRows
            ? <>Hello. Your cellar holds<FactChip label={`${size} ${size === 1 ? "bottle" : "bottles"}`} targetCardId="stock-rows" /></>
            : "Hello. Your cellar is empty."}
        </p>
      </header>

      {first ? (
        <article data-testid="collector-portrait" aria-label="Drink first" className="card-surface min-w-0 rounded-card px-md pt-sm pb-md text-ink">
          <div className="flex gap-sm">
            <div className="grid min-w-0 flex-1 content-start gap-xs">
              <p className="text-caption font-semibold text-ink-mute">Drink first</p>
              <h2 className="font-display text-heading-sm leading-tight tracking-tight text-ink"><WineName wineId={first.wineId} /></h2>
              <div><WindowBadge status={windowStatus(first.window, DEMO_YEAR)} /></div>
              <p className="text-body-sm font-semibold text-mark">{first.place}</p>
              <p className="text-body-sm text-ink-soft"><WindowLine window={first.window} /></p>
            </div>
            <BottleStand wineId={first.wineId} className="h-44" />
          </div>
        </article>
      ) : null}

      {cards.map((card) => <CardRenderer key={card.id} card={card} />)}
    </section>
  );
}
