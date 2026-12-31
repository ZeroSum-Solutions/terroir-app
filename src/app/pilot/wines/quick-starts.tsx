import Link from "next/link";

import { MEALS } from "@/domains/pilot/wines/guide/guide";
import { WINE_STYLES, type WineStyle } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { findAddress } from "./find-address";
import { StyleBottle } from "./wine-photo";

const TILE = "flex min-h-11 rounded-card border border-rule bg-surface text-control focus-ring hover:border-edge";

/** Two ways in for somebody who has no name in mind: what is on the table, and the kind of wine. Only styles that lead somewhere. */
export function QuickStarts({ styles }: { styles: readonly WineStyle[] }) {
  const meals = MEALS.filter(({ style }) => styles.includes(style));
  if (styles.length === 0) return null;
  const to = (style: WineStyle) => { const href = findAddress({ style }); return { href, scroll: false, onClick: guarded(href) }; };
  return (
    <div className="mt-sm grid gap-lg">
      <section aria-labelledby="start-meal">
        <h2 id="start-meal" className="font-serif text-subheading">What are you eating?</h2>
        <ul className="mt-sm grid grid-cols-2 gap-xs sm:grid-cols-4">
          {meals.map(({ words, style }) => (
            <li key={words}>
              <Link {...to(style)} className={`${TILE} h-full flex-col justify-center px-md py-sm`}><span className="font-medium">{words}</span><span className="text-body-sm text-ink-soft">{WINE_STYLES[style]} wines</span></Link>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="start-style">
        <h2 id="start-style" className="font-serif text-subheading">Pick a style</h2>
        <ul className="mt-sm grid grid-cols-3 gap-xs sm:grid-cols-6">
          {styles.map((style) => (
            <li key={style}><Link {...to(style)} className={`${TILE} flex-col items-center gap-xs px-xs py-sm font-medium`}><StyleBottle style={style} id={style} className="h-24 w-auto" />{WINE_STYLES[style]}</Link></li>
          ))}
        </ul>
      </section>
    </div>
  );
}
