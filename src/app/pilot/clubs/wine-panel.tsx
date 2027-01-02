"use client";

import { useState, type ComponentType } from "react";

import { vintageWords } from "@/domains/pilot/wines/port";

import { useFocusTrail } from "../people/use-focus-trail";
import { CARD, useSessionRevision } from "../setup/setup-api";
import type { WinePanelProps } from "../shell/wine-panels";
import { ClubList } from "./club-list";
import { ClubsProblem } from "./clubs-reader";
import { EventLink } from "./event-list";
import { useClubsRead } from "./use-clubs-read";

/** On a wine's page: the tastings that have it on their list. Nothing while there is none that this reader can see. */
export const WinePanel: ComponentType<WinePanelProps> = ({ wineId, editionId, accountId }) => {
  // After a return to the tab somebody may have been let into a club, or a wine may have been shown.
  const { checks } = useSessionRevision(), list = useClubsRead({ view: "wine_events", wine: wineId, ...(editionId ? { edition: editionId } : {}) }, accountId, checks), { value, problem, busy, read } = list, trail = useFocusTrail();
  // A refusal is about the person or the wine, and the page around this says it.
  const unread = problem?.code === "unknown" ? problem : null;
  const hasRows = value !== null && value.rows.length > 0, [wasShown, setWasShown] = useState(false), isAgain = wasShown && value === null && !unread && busy, isShown = hasRows || unread !== null || isAgain;
  if (isShown !== wasShown) setWasShown(isShown);
  if (!isShown) return null;
  return (
    <section tabIndex={-1} className={`${CARD} outline-none`} {...trail}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">At tastings</h2>
      <p role="status" className="mt-sm text-control text-ink-soft empty:hidden">{isAgain ? "Loading…" : ""}</p>
      {unread && !unread.ofMore ? <div className="mt-sm"><ClubsProblem problem={unread} of="tastings of this wine" onRetry={() => void read()} /></div> : null}
      <ClubList list={list} keyOf={({ pourId }) => pourId} more="Show more tastings">
        {({ event, wine: { vintage } }) => <EventLink event={event} note={editionId || vintage === null ? undefined : `Vintage: ${vintageWords(vintage)}`} />}
      </ClubList>
    </section>
  );
};
