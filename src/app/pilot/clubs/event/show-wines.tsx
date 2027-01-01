"use client";

import Link from "next/link";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { Pour } from "@/domains/pilot/clubs/port";
import { wineWords } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { AskFirst } from "../ask-first";
import type { Read } from "../clubs-api";
import { eventHref } from "../events-words";
import type { ClubsSender } from "../use-clubs-command";

type Props = { eventId: string; sender: ClubsSender; /** Reads the tasting again. */ onAsk: () => void; onDone: (words: string) => void };
const FOR_GOOD = "Everyone who can see this tasting sees it then, and you can’t cover it again.";

/** For an organiser, below one covered wine. */
export function ShowWine({ eventId, pour: { pourId, wine }, number, ...rest }: Props & { pour: Pour; number: number }) {
  const label = `wine ${number}`;
  return (
    <AskFirst size="sm" sender={rest.sender} command={{ kind: "show_wines", eventId, pourIds: [pourId] }} press="Show this wine" label={label} about={`Show ${label} now? ${FOR_GOOD}`}
      yes="Show it" no="Keep it covered" working="Showing…" onAsk={rest.onAsk} onDone={() => rest.onDone(wine ? `\u2068${wineWords(wine)}\u2069 is shown now.` : "That wine is shown now.")} />
  );
}

/** For an organiser, below the list. */
export function RunWines({ event: { eventId, wines }, isOld, ...rest }: Omit<Props, "eventId"> & { event: Read<"event">; /** The list hasn't been read since something was done to it. */ isOld: boolean }) {
  const covered = wines.flatMap(({ pourId, shownAt }) => (shownAt === null ? [pourId] : [])), href = eventHref(eventId, "wines");
  return (
    <div className="mt-md flex flex-wrap gap-xs">
      <Link href={href} onClick={guarded(href)} className={SECONDARY_LINK}>{wines.length > 0 ? "Change the list" : "Add wines"}</Link>
      {covered.length > 1 && !isOld ? (
        <AskFirst sender={rest.sender} command={{ kind: "show_wines", eventId, pourIds: covered }} press="Show every wine" about={`Show all ${covered.length} covered wines now? Everyone who can see this tasting sees them then, and you can’t cover them again.`}
          yes="Show them all" no="Keep them covered" working="Showing…" onAsk={rest.onAsk} onDone={() => rest.onDone(`${covered.length} wines are shown now.`)} />
      ) : null}
    </div>
  );
}
