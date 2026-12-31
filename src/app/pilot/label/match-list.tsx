import Link from "next/link";
import { useId, type RefObject } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { MATCH_WORDS, type LabelFound, type LabelMatch } from "@/domains/pilot/label/port";
import { CATALOGS, vintageWords, WINE_STYLES, wineWords } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { ADD_ADDRESS } from "../wines/find-address";
import { entryAddress, wineAddress } from "../wines/wines-api";

const SOFT = "text-control text-ink-soft";

/**
 * The wines that the words could mean. Each says how sure it is, and none is chosen for the person, also when there is only one.
 * A catalog's wine opens too, with the vintage on the label. Its own page is where it can be added.
 */
export function MatchList({ found: { words, matches, catalogs }, top, onOpen }: {
  found: LabelFound; /** What to bring into view. */ top: RefObject<HTMLDivElement | null>; /** When a wine is pressed, before the rest of the page is asked. */ onOpen: () => void;
}) {
  const title = useId();
  return (
    <section aria-labelledby={title} className="grid gap-md">
      <div ref={top} className="scroll-mb-[50vh]">
        <h2 id={title} className="font-serif text-subheading">{matches.length === 0 ? "Nothing found" : "Which one is it?"}</h2>
        <p className={`${SOFT} [overflow-wrap:anywhere]`}>For “{words}”.</p>
        {matches.length === 0 && <p className={SOFT}>Check the spelling, or leave out a word.</p>}
        {catalogs.length === 0 && <p className={SOFT}>No wine catalog is loaded here, so we looked only among the wines that members added.</p>}
      </div>
      {matches.length > 0 && <ul className="grid gap-sm">
        {matches.map((match) => <Match key={match.wine.from === "page" ? match.wine.wineId : `${match.wine.entry.catalog}-${match.wine.entry.entryId}`} {...match} onOpen={onOpen} />)}
      </ul>}
      {/* The words stay here, where Back finds them: an address would keep them for the next person. */}
      <Link href={ADD_ADDRESS} onClick={(event) => { onOpen(); guarded(ADD_ADDRESS)(event); }} className={`${SECONDARY_LINK} justify-self-start`}>{matches.length === 0 ? "Add a wine" : "It’s none of these: add a wine"}</Link>
    </section>
  );
}

function Match({ wine, confidence, vintage, onOpen }: LabelMatch & { onOpen: () => void }) {
  const { producer, name, style, region, country, years } = wine;
  const about = [style && WINE_STYLES[style], region, country].filter(Boolean).join(", ");
  const listed = years && (years.first === years.last ? `Vintage ${years.first}` : `Vintages ${years.first} to ${years.last}`);
  const href = wine.from === "page" ? wineAddress({ wineId: wine.wineId, editionId: null }) : entryAddress(wine.entry, vintage);
  return (
    <li className="grid justify-items-start gap-sm rounded-card border border-rule bg-surface p-md [overflow-wrap:anywhere]">
      <div>
        <p className="text-ledger font-semibold">{MATCH_WORDS[confidence]}</p>
        <h3 className="font-serif text-subheading">{name}</h3>
        <p className="text-control">{producer}</p>
        {about && <p className={SOFT}>{about}</p>}
        {listed && <p className={SOFT}>{listed}</p>}
        {vintage !== null && <p className={SOFT}>Your label says {vintageWords(vintage)}.</p>}
      </div>
      {wine.from === "catalog" && <p className={SOFT}>From a catalog: {CATALOGS[wine.entry.catalog].name}, {CATALOGS[wine.entry.catalog].licence}.</p>}
      <Link href={href} onClick={(event) => { onOpen(); guarded(href)(event); }} className={SECONDARY_LINK}>
        {/* The style and the place, because an estate can call its red and its white the same. */}
        Open this wine<span className="sr-only">: {wineWords({ producer, name, vintage: null })}{about && `. ${about}`}</span>
      </Link>
    </li>
  );
}
