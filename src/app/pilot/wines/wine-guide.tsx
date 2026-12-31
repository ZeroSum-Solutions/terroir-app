import type { ReactNode } from "react";

import { AXES, inFahrenheit, knownGrapes, listOf, pairingsFor, regionOf, servingFor, tasteOf, vintageStory, type AxisValue, type WineKind } from "@/domains/pilot/wines/guide/guide";
import type { Vintage } from "@/domains/pilot/wines/port";
import { CARD } from "../setup/setup-api";

const SOFT = "text-body-sm text-ink-soft";

function Part({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={`${CARD} grid gap-md`}>
      <h2 id={id} className="font-serif text-subheading">{title}</h2>
      {children}
    </section>
  );
}
function Chips({ label, words }: { label: string; words: readonly string[] }) {
  return (
    <ul aria-label={label} className="flex flex-wrap gap-xs">
      {words.map((word) => <li key={word} className="rounded-pill bg-surface-sunken px-sm py-3xs text-control first-letter:uppercase">{word}</li>)}
    </ul>
  );
}

/** The word says it. The line is for the eye. */
function Meter({ one: { axis, value, words } }: { one: AxisValue }) {
  const { label, from, to } = AXES[axis];
  return (
    <div>
      <dt className="flex justify-between gap-sm text-control"><span className="font-medium">{label}</span></dt>
      <dd>
        <span className="sr-only">{words}</span>
        <span aria-hidden="true" className="mt-3xs grid grid-cols-[4rem_minmax(0,1fr)_3.5rem] items-center gap-sm">
          <span className={SOFT}>{from}</span>
          <span className="relative block h-2 rounded-pill bg-surface-sunken">
            <span className="absolute inset-y-0 w-1/5 rounded-pill bg-mark" style={{ left: `${(value - 1) * 20}%` }} />
          </span>
          <span className={`${SOFT} text-right`}>{to}</span>
        </span>
      </dd>
    </div>
  );
}

/** How this kind of wine tastes, what to eat with it and how to serve it. It shows only what the facts of the page settle. */
export function WineTaste({ kind, listed }: { kind: WineKind; /** What a catalog says it goes with, which then stands in for the guide's own list. */ listed?: { dishes: readonly string[]; by: string } }) {
  const taste = tasteOf(kind), guide = pairingsFor(kind), serving = servingFor(kind), isListed = listed !== undefined && listed.dishes.length > 0;
  const pairings = isListed ? { dishes: listed.dishes, classics: guide?.classics ?? [] } : guide;
  return (
    <>
      {taste ? (
        <Part id="wine-taste" title="How it usually tastes">
          <dl className="grid gap-sm">{taste.axes.map((one) => <Meter key={one.axis} one={one} />)}</dl>
          {taste.variesInSweetness ? <p className="text-control">It can be dry or sweet. The label often says which.</p> : null}
          <Chips label="Flavours" words={taste.flavours} />
          <p className={SOFT}>Typical of {taste.basis}. From Terroir&apos;s wine guide, not a tasting of this bottle.</p>
        </Part>
      ) : null}
      {pairings ? (
        <Part id="wine-food" title="Goes well with">
          <Chips label="Dishes" words={pairings.dishes} />
          {pairings.classics.length > 0 ? <p className="text-control"><span className="font-medium">A classic match:</span> {listOf(pairings.classics)}.</p> : null}
          <p className={SOFT}>{isListed ? `The dishes are from ${listed.by}${pairings.classics.length > 0 ? ", the classic match from Terroir's pairing guide" : ""}.` : "Rules of thumb from Terroir's pairing guide."}</p>
        </Part>
      ) : null}
      {serving ? (
        <Part id="wine-serving" title="How to serve it">
          <p className="font-serif text-heading-sm font-bold">{serving.celsius.join(" to ")} °C <span className="text-control font-normal text-ink-soft">({inFahrenheit(serving.celsius).join(" to ")} °F)</span></p>
          <p className="text-control">{serving.tip}</p>
        </Part>
      ) : null}
    </>
  );
}

/** The chosen vintage, the region and the grapes behind the wine. */
export function WineBackground({ kind, vintage }: { kind: WineKind; vintage: Vintage | null }) {
  const place = regionOf(kind)?.notes, grapes = knownGrapes(kind);
  const year = vintage === null ? null : vintageStory(kind, vintage, new Date().getFullYear());
  if (!place && grapes.length === 0 && year === null) return null;
  return (
    <>
      {year ? (
        <Part id="wine-year" title={vintage === "non_vintage" ? "Non-vintage" : `The ${vintage} vintage`}>
          <p className="text-control">{year.age}</p>
          {year.weather && place ? <p className="text-control"><span className="font-medium">In {place.name}:</span> {year.weather}</p> : null}
          {year.weather ? <p className={SOFT}>About the region that year. A single producer can differ.</p> : null}
        </Part>
      ) : null}
      {place ? (
        <Part id="wine-region" title={place.name}>
          <p className="text-control">{place.about}</p>
          <dl className="grid gap-sm text-control">
            {[["Known for", place.knownFor], ["Climate", place.climate]].map(([label, words]) => (
              <div key={label} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-sm"><dt className="text-ink-soft">{label}</dt><dd>{words}</dd></div>
            ))}
          </dl>
        </Part>
      ) : null}
      {grapes.length > 0 ? (
        <Part id="wine-grapes" title={grapes.length === 1 ? "The grape" : "The grapes"}>
          <dl className="grid gap-md text-control">
            {grapes.map(({ key, name, about }) => <div key={key}><dt className="font-medium">{name}</dt><dd className="mt-3xs text-ink-soft">{about}</dd></div>)}
          </dl>
        </Part>
      ) : null}
      {place || grapes.length > 0 ? <p className={SOFT}>Region, vintage and grape notes are from Terroir&apos;s wine guide.</p> : null}
    </>
  );
}
