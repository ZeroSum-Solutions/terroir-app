"use client";

import { useState, type CSSProperties } from "react";
import { CapsuleThumb } from "@/components/terroir-ui/capsule-thumb";
import { PressButton } from "@/components/terroir-ui/press-button";
import { StatusChip } from "@/components/status-chip";
import { cn } from "@/lib/utils";
import { SCREEN_LABEL } from "./answers";
import { SAMPLE_VENUE } from "./sample-cellar";
import type { TourColour, TourPanelProps, TourRole, TourScreen, TourWine } from "./types";
import { pct, plural, usd } from "./windows";

const BOTTLE_ML = 750;
const GLASS_ML = 150;
const LOW_STOCK = 2;
const SHOWN = 5;

const COLOUR_LABEL: Record<TourColour, string> = { red: "Red", white: "White", rose: "Rose", sparkling: "Sparkling" };
/** Four different tokens, the same set Atlas uses, so no two styles ever share a colour in either theme. */
const COLOUR_FILL: Record<TourColour, string> = { red: "bg-primary", white: "bg-lit", rose: "bg-risk-fill", sparkling: "bg-hold" };
const ROLE_LABEL: Record<TourRole, string> = { collector: "Collector", owner: "Owner", manager: "Manager", staff: "Staff" };
const NAV: { screen: TourScreen; title: string }[] = [
  { screen: "cellar", title: "Cellar" },
  { screen: "insights", title: "Insights" },
  { screen: "service", title: "Service" },
  { screen: "count", title: "Count" },
];

type Kind = "past" | "low" | "open";
type Priority = { wine: TourWine; kind: Kind; label: string; detail: string };

/** Things to look at before service, most pressing first. */
function priorities(wines: TourWine[], currentYear: number): Priority[] {
  const out: Priority[] = [];
  for (const w of wines) {
    if (w.remaining > 0) {
      const glasses = Math.floor(w.remaining / GLASS_ML);
      out.push({ wine: w, kind: "open", label: "Open bottle",
        detail: `${w.remaining} ml left, about ${glasses} ${glasses === 1 ? "glass" : "glasses"} to pour` });
    }
    if (w.until < currentYear && (w.bottles > 0 || w.remaining > 0)) {
      out.push({ wine: w, kind: "past", label: "Past its window",
        detail: `Window closed in ${w.until}. Taste before serving` });
    } else if (w.bottles <= LOW_STOCK) {
      out.push({ wine: w, kind: "low", label: "Low stock",
        detail: `${plural(w.bottles, "sealed bottle")} in bin ${w.bin}${w.glass > 0 ? ", poured by the glass" : ""}` });
    }
  }
  const rank: Record<Kind, number> = { past: 0, low: 1, open: 2 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || a.wine.bottles - b.wine.bottles || a.wine.id.localeCompare(b.wine.id));
}

function overviewModel(wines: TourWine[], currentYear: number) {
  const bottles = wines.reduce((s, w) => s + w.bottles, 0);
  const atCost = wines.reduce((s, w) => s + w.bottles * w.cost, 0);
  const atList = wines.reduce((s, w) => s + w.bottles * w.price, 0);
  const pours = BOTTLE_ML / GLASS_ML;
  const byGlass = wines.filter((w) => w.glass > 0).map((w) => ({ wine: w, perBottle: w.glass * pours, lift: w.glass * pours - w.price }));
  const colours = (["red", "white", "rose", "sparkling"] as const)
    .map((colour) => {
      const set = wines.filter((w) => w.colour === colour);
      const count = set.reduce((s, w) => s + w.bottles, 0);
      const cost = set.reduce((s, w) => s + w.bottles * w.cost, 0);
      return { colour, count, cost };
    })
    .filter((c) => c.count > 0);
  const earners = [...wines]
    .sort((a, b) => b.price - b.cost - (a.price - a.cost) || a.id.localeCompare(b.id))
    .slice(0, 4);
  const ready = wines.filter((w) => w.from <= currentYear && w.until >= currentYear && w.bottles > 0).length;
  const low = wines.filter((w) => w.bottles <= LOW_STOCK).length;
  return { bottles, atCost, atList, byGlass, colours, earners, ready, low };
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-grey">{label}</dt>
      <dd className="tabular font-serif text-heading-sm text-ink">{value}</dd>
    </div>
  );
}

function CardHead({ title, note }: { title: string; note?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-sm gap-y-2xs">
      <h2 className="font-serif text-subheading text-ink">{title}</h2>
      {note ? <span className="text-caption text-grey">{note}</span> : null}
    </div>
  );
}

const rowButton = "flex min-h-11 w-full items-center gap-sm rounded-md px-xs py-xs text-left hover:bg-surface-raised focus-ring";

export function OverviewPanel({ wines, role, currentYear, openWine, go, ask }: TourPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const money = role !== "staff";
  const data = overviewModel(wines, currentYear);
  const items = priorities(wines, currentYear);
  const shown = expanded ? items : items.slice(0, SHOWN);
  const mixTotal = money ? data.atCost : data.bottles;
  const share = (c: { count: number; cost: number }) => pct(money ? c.cost : c.count, mixTotal);
  const maxGross = Math.max(1, ...data.earners.map((w) => w.price - w.cost));

  return (
    <section className="flex flex-col gap-lg" aria-labelledby="tour-overview-title">
      <header className="flex flex-col gap-2xs">
        <p className="text-micro uppercase tracking-[0.13em] text-grey">{SAMPLE_VENUE} · {ROLE_LABEL[role]}</p>
        <h1 id="tour-overview-title" className="font-serif text-heading text-ink">Tonight&apos;s service</h1>
        <p className="text-body-sm text-ink-soft">
          {plural(data.bottles, "sealed bottle")} across {plural(wines.length, "bin")}. {data.ready} in their window,{" "}
          {data.low} with two bottles or fewer and {data.byGlass.length} listed by the glass.
        </p>
      </header>

      <article className="card-surface flex flex-col gap-md rounded-card p-md">
        <h2 className="font-serif text-subheading text-ink">Sealed inventory</h2>
        <dl className="grid grid-cols-2 gap-md sm:grid-cols-3">
          <Figure label="Sealed bottles" value={String(data.bottles)} />
          {money ? <Figure label="Cellar at cost" value={usd.format(data.atCost)} /> : null}
          {money ? <Figure label="At list price" value={usd.format(data.atList)} /> : null}
          {money ? <Figure label="Blended margin" value={`${pct(data.atList - data.atCost, data.atList)}%`} /> : null}
        </dl>
        <div className="flex flex-col gap-xs">
          <p id="tour-overview-mix" className="text-caption text-grey">{money ? "Cost by style" : "Bottles by style"}</p>
          {/* A surface gap between segments, and the legend in the same left-to-right order, so
              neighbouring segments never read as one block whatever their contrast. */}
          <div className="flex h-3 w-full gap-2xs overflow-hidden rounded-pill bg-surface" aria-hidden="true">
            {data.colours.map((c) => (
              <span key={c.colour} data-colour={c.colour} className={cn("h-full", COLOUR_FILL[c.colour])}
                style={{ width: `${Math.max(share(c), 2)}%` } as CSSProperties} />
            ))}
          </div>
          <ul aria-labelledby="tour-overview-mix" className="flex flex-wrap gap-x-md gap-y-2xs text-body-sm text-ink">
            {data.colours.map((c) => (
              <li key={c.colour} className="flex items-center gap-2xs">
                <span className={cn("size-2.5 rounded-pill", COLOUR_FILL[c.colour])} aria-hidden="true" />
                {COLOUR_LABEL[c.colour]}{" "}
                <span className="tabular text-grey">
                  {share(c)}% · {c.count} btl{money ? ` · ${usd.format(c.cost)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </article>

      <div className="grid gap-lg md:grid-cols-2">
        <article className="card-surface flex flex-col gap-sm rounded-card p-md">
          <CardHead title="Before doors open" note={plural(items.length, "item")} />
          {items.length === 0 ? (
            <p className="text-body-sm text-ink-soft">Nothing needs you before service. Every bin is stocked and in its window.</p>
          ) : (
            <ol id="tour-overview-priorities" className="flex flex-col gap-2xs">
              {shown.map((p) => (
                <li key={`${p.kind}-${p.wine.id}`}>
                  <button type="button" className={rowButton} onClick={() => openWine(p.wine.id)}>
                    <CapsuleThumb label={COLOUR_LABEL[p.wine.colour]} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-body text-ink">
                        {p.wine.name} <span className="tabular text-grey">{p.wine.vintage}</span>
                      </span>
                      <span className="text-caption text-ink-soft">{p.detail}</span>
                    </span>
                    <span className="sr-only">, </span>
                    <StatusChip tone={p.kind === "past" ? "urgent" : p.kind === "low" ? "attention" : "neutral"}>{p.label}</StatusChip>
                  </button>
                </li>
              ))}
            </ol>
          )}
          {items.length > SHOWN ? (
            <PressButton aria-expanded={expanded} aria-controls="tour-overview-priorities" onClick={() => setExpanded((v) => !v)}>
              {expanded ? "Show fewer" : `Show all ${items.length} items`}
            </PressButton>
          ) : null}
          <div className="flex flex-wrap gap-xs">
            <PressButton onClick={() => go("count")}>Start the count</PressButton>
            <PressButton onClick={() => ask("What is running low?")}>Review low stock</PressButton>
          </div>
        </article>

        {money ? (
          <article className="card-surface flex flex-col gap-sm rounded-card p-md">
            <CardHead title="Gross profit per bottle" note="List less cost" />
            <ol className="flex flex-col gap-2xs">
              {data.earners.map((w) => {
                const gross = w.price - w.cost;
                return (
                  <li key={w.id}>
                    <button type="button" className={rowButton} onClick={() => openWine(w.id)}>
                      <span className="flex min-w-0 flex-1 flex-col gap-2xs">
                        <span className="truncate text-body text-ink">{w.name}</span>
                        <span className="block h-2 w-full overflow-hidden rounded-pill bg-surface-sunken" aria-hidden="true">
                          <span className="block h-full rounded-pill bg-primary" style={{ width: `${(gross / maxGross) * 100}%` }} />
                        </span>
                      </span>
                      <span className="flex flex-col items-end">
                        <span className="tabular text-body text-ink">{usd.format(gross)}</span>
                        <span className="tabular text-caption text-grey">{pct(gross, w.price)}% margin</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </article>
        ) : null}
      </div>

      {data.byGlass.length > 0 ? (
        <article className="card-surface flex flex-col gap-sm rounded-card p-md">
          <CardHead title="By the glass tonight" note="Five 150 ml pours a bottle" />
          <ul aria-label="Wines poured by the glass" className="grid gap-2xs sm:grid-cols-2">
            {data.byGlass.map(({ wine: w, perBottle, lift }) => (
              <li key={w.id}>
                <button type="button" className={rowButton} onClick={() => openWine(w.id)}>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body text-ink">{w.name}</span>
                    <span className="tabular text-caption text-ink-soft">
                      {usd.format(w.glass)} a glass · {usd.format(perBottle)} a bottle poured
                    </span>
                  </span>
                  <span className="tabular text-caption text-ink">
                    {lift >= 0 ? `${usd.format(lift)} over list` : `${usd.format(-lift)} under list`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </article>
      ) : null}

      <nav aria-label="Owner screens" className="grid grid-cols-2 gap-sm sm:grid-cols-4">
        {NAV.map((n) => (
          <button key={n.screen} type="button" onClick={() => go(n.screen)}
            className="card-surface flex min-h-11 flex-col items-start gap-2xs rounded-card p-md text-left hover:bg-surface-raised focus-ring">
            <span className="font-serif text-subheading text-ink">{n.title}</span>
            <span className="text-caption text-grey">{SCREEN_LABEL[n.screen]}</span>
          </button>
        ))}
      </nav>
    </section>
  );
}
