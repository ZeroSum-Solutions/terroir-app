"use client";

import { useId } from "react";
import { GlassWater, MapPin, MessageCircle, Wine as WineIcon } from "lucide-react";
import { Fact } from "@/components/detail-sections";
import { DrinkWindowTimeline } from "@/components/drink-window-timeline";
import { StatusChip } from "@/components/status-chip";
import { CapsuleThumb } from "@/components/terroir-ui/capsule-thumb";
import { PressButton } from "@/components/terroir-ui/press-button";
import { windowText } from "./answers";
import { COLOUR_NAME, PHASE_TONE, phaseOf } from "./cellar-panel";
import type { StockAction, TourRole, TourWine, WineDetailProps } from "./types";
import { usd } from "./windows";

type Money = [label: string, value: string];

/** Staff never see cost. Collectors see what they paid and what it is worth. */
export function moneyFacts(wine: TourWine, role: TourRole): Money[] {
  const glass: Money[] = wine.glass > 0 ? [["Glass", usd.format(wine.glass)]] : [];
  if (role === "collector") return [["Paid", usd.format(wine.cost)], ["Value", usd.format(wine.price)]];
  if (role === "staff") return [["List", usd.format(wine.price)], ...glass];
  return [["Cost", usd.format(wine.cost)], ["List", usd.format(wine.price)], ...glass];
}

export type DetailAction = {
  label: string;
  action: StockAction;
  amount: number;
  disabled: boolean;
  hint?: string;
};

/** The one stock action the detail offers for this role and this bottle. */
export function primaryAction(wine: TourWine, role: TourRole, size: number): DetailAction {
  if (role === "collector") {
    const empty = wine.bottles < 1;
    return { label: "Drink one", action: "drink", amount: 1, disabled: empty, hint: empty ? "No sealed bottles left" : undefined };
  }
  if (wine.glass === 0) {
    const empty = wine.bottles < 1;
    return {
      label: "Serve a bottle",
      action: "drink",
      amount: 1,
      disabled: empty,
      hint: empty ? "No bottles left" : "Available by the bottle only",
    };
  }
  if (wine.remaining > 0 && wine.remaining >= size) {
    return { label: `Pour ${size} ml`, action: "pour", amount: size, disabled: false };
  }
  if (wine.remaining > 0) {
    return {
      label: `Pour the last ${wine.remaining} ml`,
      action: "pour",
      amount: wine.remaining,
      disabled: false,
      hint: `Less than ${size} ml left in the open bottle`,
    };
  }
  const sealed = wine.bottles > 0;
  return { label: "Open a bottle", action: "open", amount: 1, disabled: !sealed, hint: sealed ? undefined : "Nothing sealed to open" };
}

/** Up to three other wines that share the colour or the region, closest first. */
export function relatedPicks(wines: TourWine[], wine: TourWine, currentYear: number): TourWine[] {
  const score = (other: TourWine) =>
    (other.colour === wine.colour ? 3 : 0) +
    (other.region === wine.region ? 2 : 0) +
    (other.grape === wine.grape ? 1 : 0) +
    (phaseOf(other, currentYear) === "ready" ? 1 : 0);
  return wines
    .filter((other) => other.id !== wine.id && (other.colour === wine.colour || other.region === wine.region))
    .map((other) => ({ other, s: score(other) }))
    .sort((a, b) => b.s - a.s || a.other.id.localeCompare(b.other.id))
    .slice(0, 3)
    .map(({ other }) => other);
}

const subheading = "text-caption font-medium uppercase text-grey";

export function WineDetail({ wine, wines, role, currentYear, size, openWine, ask, propose }: WineDetailProps) {
  const headingId = useId();
  const phase = phaseOf(wine, currentYear);
  const action = primaryAction(wine, role, size);
  const picks = relatedPicks(wines, wine, currentYear);
  const hintId = `${headingId}-hint`;

  return (
    <article aria-labelledby={headingId} className="flex flex-col gap-lg">
      <header className="flex items-start gap-md">
        <CapsuleThumb label={COLOUR_NAME[wine.colour]} />
        <div className="min-w-0">
          <p className="text-caption uppercase text-grey">
            {wine.producer} · <span className="tabular">{wine.vintage}</span>
          </p>
          <h2 id={headingId} className="font-serif text-heading text-ink">{wine.name}</h2>
          <p className="text-body-sm text-ink-soft">{wine.grape}, {COLOUR_NAME[wine.colour].toLowerCase()}</p>
        </div>
      </header>

      <dl className="grid gap-x-lg sm:grid-cols-2 tabular">
        <Fact label="Bottles" value={String(wine.bottles)} />
        {wine.remaining > 0 && <Fact label="Open" value={`${wine.remaining} ml`} />}
        {moneyFacts(wine, role).map(([label, value]) => (
          <Fact key={label} label={label} value={value} />
        ))}
        <Fact
          label="Bin"
          value={
            <span className="inline-flex items-center gap-3xs">
              <MapPin size={14} aria-hidden="true" />
              {wine.bin}
            </span>
          }
        />
        <Fact label="Region" value={`${wine.region}, ${wine.country}`} />
      </dl>

      <section aria-labelledby={`${headingId}-window`} className="flex flex-col gap-sm">
        <div className="flex flex-wrap items-center justify-between gap-xs">
          <h3 id={`${headingId}-window`} className={subheading}>Drinking window</h3>
          <StatusChip tone={PHASE_TONE[phase]}>{windowText(wine, currentYear)}</StatusChip>
        </div>
        <p className="sr-only">
          Window {wine.from} to {wine.until}. Now {currentYear}.
        </p>
        <DrinkWindowTimeline start={wine.from} end={wine.until} currentYear={currentYear} size="full" />
      </section>

      <section aria-labelledby={`${headingId}-note`} className="flex flex-col gap-xs">
        <h3 id={`${headingId}-note`} className={subheading}>Tasting note</h3>
        <p className="text-body text-ink">{wine.note}</p>
        <p className="flex items-start gap-xs text-body-sm text-ink">
          <GlassWater size={16} aria-hidden="true" className="mt-3xs shrink-0 text-grey" />
          <span>
            <span className="text-grey">Pairs with </span>
            {wine.pairing}
          </span>
        </p>
      </section>

      <div className="flex flex-col gap-xs">
        <div className="flex flex-wrap gap-xs">
          <PressButton
            tone="primary"
            aria-haspopup="dialog"
            disabled={action.disabled}
            aria-describedby={action.hint ? hintId : undefined}
            onClick={() => propose(wine.id, action.action, action.amount)}
            className="inline-flex items-center gap-xs"
          >
            <WineIcon size={18} aria-hidden="true" />
            {action.label}
          </PressButton>
          <PressButton
            onClick={() => ask(`Tell me about the ${wine.vintage} ${wine.producer} ${wine.name}`)}
            className="inline-flex items-center gap-xs"
          >
            <MessageCircle size={18} aria-hidden="true" />
            Ask about this wine
          </PressButton>
        </div>
        {action.hint && <p id={hintId} className="text-body-sm text-grey">{action.hint}</p>}
      </div>

      {picks.length > 0 && (
        <section aria-labelledby={`${headingId}-picks`} className="flex flex-col gap-xs">
          <h3 id={`${headingId}-picks`} className={subheading}>Related picks</h3>
          <ul className="flex flex-col gap-xs">
            {picks.map((pick) => (
              <li key={pick.id}>
                <button
                  type="button"
                  onClick={() => openWine(pick.id)}
                  className="focus-ring card-surface flex min-h-11 w-full items-center gap-sm rounded-md p-xs text-left hover:bg-surface-raised"
                >
                  <CapsuleThumb label={COLOUR_NAME[pick.colour]} />
                  <span className="min-w-0">
                    <span className="block truncate text-body font-medium text-ink">{pick.name}</span>
                    <span className="block truncate text-body-sm text-grey">
                      {pick.producer} <span className="tabular">{pick.vintage}</span> · Bin {pick.bin}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
