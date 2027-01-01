"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";

import type { Pour } from "@/domains/pilot/clubs/port";
import { wineWords } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { CARD } from "../../setup/setup-api";
import type { Read, Refused } from "../clubs-api";
import { ClubsProblem } from "../clubs-reader";
import { wineHref } from "../events-words";
import { useMayGoOn } from "../last-press";

/** The wines in the order they are poured. A covered one has its number and nothing else, except for organisers. */
export function EventWines({ event: { wines, blind, me, state }, said, problem, below, children }: {
  event: Read<"event">; /** What the last press here did. */ said: string; problem: Refused | null; /** What stands below the list. */ below: ReactNode; /** What stands below one wine. */ children: (pour: Pour, number: number) => ReactNode;
}) {
  const line = useRef<HTMLParagraphElement>(null), mayGoOn = useMayGoOn();
  // The button that was pressed goes, so the reader goes on at what it did.
  useEffect(() => { if (said && mayGoOn(line.current)) line.current?.focus(); }, [said, mayGoOn]);
  const runs = me?.place === "organiser", isCovered = wines.some(({ shownAt }) => shownAt === null);
  return (
    <section tabIndex={-1} className={`${CARD} focus-ring`}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">The wines</h2>
      <p ref={line} role="status" tabIndex={-1} className="mt-sm text-control font-medium empty:hidden focus-ring">{said}</p>
      {problem ? <div className="mt-sm"><ClubsProblem problem={problem} /></div> : null}
      {state === "cancelled" ? (isCovered ? <p className="mt-sm text-control text-ink-soft">This tasting was cancelled, so its covered wines stay covered.{runs ? " Only organisers see which they are." : ""}</p> : null)
        : blind || isCovered ? <p className="mt-sm text-control text-ink-soft">This is a blind tasting. {runs ? "Other people see a covered wine only once you show it." : "An organiser shows each wine when it’s time."}</p> : null}
      {wines.length === 0 ? <p className="mt-sm text-control text-ink-soft">No wines are on the list yet.</p> : (
        <ol className="mt-sm">
          {wines.map((pour, index) => (
            <li key={pour.pourId} className="flex items-baseline gap-md border-t border-rule py-xs text-control first:border-t-0">
              <span className="min-w-6 text-ink-soft tabular-nums">{index + 1}</span>
              <div className="min-w-0 flex-1"><Wine pour={pour} />{children(pour, index + 1)}</div>
            </li>
          ))}
        </ol>
      )}
      {below}
    </section>
  );
}

function Wine({ pour: { wine, shownAt } }: { pour: Pour }) {
  const words = "flex min-h-11 items-center text-ink-soft";
  // Without a name a covered wine and a page that a moderator took down look the same but for this.
  if (wine === null) return <p className={words}>{shownAt === null ? "Covered" : "This wine’s page was taken down."}</p>;
  const href = wineHref(wine);
  return (
    <>
      <Link href={href} onClick={guarded(href)} className="flex min-h-11 items-center font-medium wrap-anywhere focus-ring"><bdi>{wineWords(wine)}</bdi></Link>
      {shownAt === null ? <p className="pb-xs text-ink-soft">Covered for everyone but organisers</p> : null}
    </>
  );
}
