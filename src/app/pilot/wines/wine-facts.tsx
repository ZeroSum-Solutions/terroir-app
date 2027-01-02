import Link from "next/link";
import type { ReactNode } from "react";

import { CONFIDENCE, vintageWords, WINE_STYLES, type Origin, type WineFact, type WinesRead } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { CARD } from "../setup/setup-api";
import { wineAddress } from "./wines-api";

type WinePage = WinesRead<"wine">;
type Edition = WinePage["vintages"][number];

export const FIELDS: Record<WineFact["field"], string> = { style: "Style", country: "Country", region: "Region", grapes: "Grapes" };
export const valueOf = (fact: WineFact): string => fact.field === "style" ? WINE_STYLES[fact.value] : fact.field === "grapes" ? fact.value.join(", ") : fact.value;

const keyOf = ({ name, url, licence, confidence }: Origin) => JSON.stringify([name, url, licence, confidence]);
export const isSameOrigin = (one: Origin, other: Origin) => keyOf(one) === keyOf(other);
/** The page says below its title where it comes from. A part says it again only when some of it comes from elsewhere, and then of everything in it. */
const saysMore = (things: { origin: Origin }[], pageOrigin: Origin) => things.some(({ origin }) => !isSameOrigin(origin, pageOrigin));

/** What comes from one place is shown together, with that place below it once. Two facts that differ in any part of it are apart. */
function byOrigin<T extends { origin: Origin }>(things: T[]): { origin: Origin; things: T[] }[] {
  const groups = new Map<string, { origin: Origin; things: T[] }>();
  for (const thing of things) {
    const key = keyOf(thing.origin);
    const group = groups.get(key);
    if (group) group.things.push(thing); else groups.set(key, { origin: thing.origin, things: [thing] });
  }
  return [...groups.values()];
}

/** Where something comes from, under which licence, and how sure we are of it. */
export function Source({ origin, children }: { origin: Origin; children?: ReactNode }) {
  return (
    <p className="text-body-sm text-ink-soft">
      {children}
      {origin.url === null ? origin.name : <a href={origin.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 focus-ring">{origin.name}</a>}
      {origin.licence === null ? null : `, ${origin.licence}`}. {CONFIDENCE[origin.confidence]}.
    </p>
  );
}

export function Facts({ facts, pageOrigin }: { facts: WineFact[]; pageOrigin: Origin }) {
  const sourced = saysMore(facts, pageOrigin);
  return (
    <section className={CARD} aria-labelledby="wine-facts">
      <h2 id="wine-facts" className="font-serif text-subheading">About this wine</h2>
      {facts.length === 0 ? <p className="mt-xs text-control text-ink-soft">Nobody has added its style, place or grapes yet.</p> : null}
      {byOrigin(facts).map(({ origin, things }) => (
        <div key={things[0].field} className="mt-md">
          <dl className="grid gap-sm text-control">
            {things.map((fact) => (
              <div key={fact.field} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-sm">
                <dt className="text-ink-soft">{FIELDS[fact.field]}</dt>
                <dd className="font-medium wrap-anywhere">{valueOf(fact)}</dd>
              </div>
            ))}
          </dl>
          {sourced ? <div className="mt-sm"><Source origin={origin} /></div> : null}
        </div>
      ))}
    </section>
  );
}

const CHOICE = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-pill border px-md text-control font-medium focus-ring";
export const CHOSEN = `${CHOICE} border-ink bg-ink text-surface hover:text-surface`, OTHER = `${CHOICE} border-rule-strong bg-surface text-ink`;
const inWords = ({ vintage }: Edition) => vintage === "non_vintage" ? "Non-vintage" : vintageWords(vintage);

/** One vintage, or the wine as a whole. Each choice is an address of its own, so it can be shared and Back undoes it. */
export function Vintages({ wineId, vintages, chosen, pageOrigin, children }: { wineId: string; vintages: Edition[]; chosen: Edition | null; pageOrigin: Origin; /** The way to add one. */ children?: ReactNode }) {
  const choice = (editionId: string | null, words: string) => {
    const href = wineAddress({ wineId, editionId }), now = (chosen?.editionId ?? null) === editionId;
    return <li key={editionId}><Link href={href} scroll={false} onClick={guarded(href)} aria-current={now ? "true" : undefined} className={now ? CHOSEN : OTHER}>{words}</Link></li>;
  };
  const shown = chosen ? [chosen] : vintages, sources = saysMore(shown, pageOrigin) ? byOrigin(shown) : [];
  return (
    <section aria-labelledby="wine-vintages">
      <h2 id="wine-vintages" className="font-serif text-subheading">Vintages</h2>
      {vintages.length === 0 ? <p className="mt-xs text-control text-ink-soft">Nobody has added a vintage yet.</p> : (
        <>
          <ul className="mt-sm flex flex-wrap gap-xs">
            {choice(null, "All")}
            {vintages.map((edition) => choice(edition.editionId, inWords(edition)))}
          </ul>
          <div className="mt-sm grid gap-xs empty:hidden">
            {sources.map(({ origin, things }) => <Source key={things[0].editionId} origin={origin}>{sources.length > 1 ? `${things.map(inWords).join(", ")}: ` : null}</Source>)}
          </div>
        </>
      )}
      {children}
    </section>
  );
}
