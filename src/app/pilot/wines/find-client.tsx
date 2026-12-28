"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import styles from "../service/pilot-flow.module.css";
import { PRIMARY_LINK, type Refused } from "../setup/setup-api";
import { ADD_ADDRESS, findAddress, type Asked } from "./find-address";
import { FindForm } from "./find-form";
import { useFound } from "./use-found";
import { WineRow } from "./wine-row";
import { isFinal } from "./wines-api";

const SOFT = "text-control text-ink-soft";
const ME = "/pilot/people/me";

/** Finding and browsing the wines that have a page, for a visitor too. */
export function FindClient({ asked }: { asked: Asked }) {
  const router = useRouter();
  const found = useFound(asked);
  const { list, refused } = found;

  function find(next: Asked) {
    const address = findAddress(next);
    // The same words again: the address stays, so the list is asked for again here.
    if (address === findAddress(asked)) found.restart(); else router.push(address, { scroll: false });
  }
  return (
    <>
      <header className={styles.pageHead}>
        <h1 className="font-serif">Wines</h1>
        <p>Find a wine, or look round by style, place, grape and year. Members added every wine here.</p>
      </header>
      <div className="grid gap-lg">
        <FindForm asked={asked} onFind={find} />
        <Results asked={asked} found={found} />
        {list && list.wines.length > 0 ? (
          <div className="grid justify-items-start gap-sm border-t border-rule pt-lg">
            <p className="text-control">Is your wine not here?</p>
            <Link href={ADD_ADDRESS} onClick={guarded(ADD_ADDRESS)} className={SECONDARY_LINK}>Add a wine</Link>
          </div>
        ) : null}
        {refused && list === null ? (
          <div className="grid justify-items-start gap-sm">
            <p role="alert" className="text-control text-risk-ink">{refused.message}</p>
            <WayOn refused={refused} retry={found.retry} />
          </div>
        ) : null}
      </div>
    </>
  );
}

/** What helps after a refusal: the answer about age, another try, or nothing when that would end the same. */
function WayOn({ refused, retry }: { refused: Refused; retry: () => void }) {
  if (isFinal(refused)) return null;
  if (refused.code === "PEOPLE_AGE_NEEDED") return <Link href={ME} onClick={guarded(ME)} className={PRIMARY_LINK}>Answer on Your profile</Link>;
  return <PressButton onClick={retry}>Try again</PressButton>;
}

function statusOf({ list, refused, isGoingOn }: ReturnType<typeof useFound>): string {
  if (list === null) return refused ? "" : "Looking for wines…";
  if (isGoingOn) return "Looking for more wines…";
  const count = list.wines.length;
  return count === 0 ? "No wine found." : `${count === 1 ? "1 wine" : `${count} wines`}${list.next === null ? "." : ", and there are more."}`;
}

function Results({ asked, found }: { asked: Asked; found: ReturnType<typeof useFound> }) {
  const { list, refused, isGoingOn } = found;
  const title = useId(), rows = useRef<HTMLUListElement>(null);
  /** The first of the rows that "Show more" is to bring. The button goes, or is below them, so that row takes the focus. */
  const awaited = useRef<number | null>(null);
  const count = list?.wines.length ?? 0, isAsked = findAddress(asked) !== "/pilot/wines";
  useEffect(() => {
    if (awaited.current === null || count <= awaited.current) return;
    rows.current?.querySelectorAll("li")[awaited.current]?.focus();
    awaited.current = null;
  }, [count]);
  return (
    <section aria-labelledby={title}>
      <h2 id={title} className="font-serif text-subheading">{isAsked ? "What we found" : "Every wine"}</h2>
      <p role="status" className={SOFT}>{statusOf(found)}</p>
      {list && count === 0 ? (
        <div className="mt-md grid justify-items-start gap-sm">
          <p className={SOFT}>{isAsked ? "Check the spelling, or leave out a word or a choice. If the wine isn’t here yet, you can add it." : "Nobody has added a wine yet. You can add the first."}</p>
          <Link href={ADD_ADDRESS} onClick={guarded(ADD_ADDRESS)} className={PRIMARY_LINK}>Add a wine</Link>
        </div>
      ) : null}
      {list && count > 0 ? (
        <ul ref={rows} className="mt-sm divide-y divide-rule border-y border-rule">
          {list.wines.map((wine) => <WineRow key={wine.wineId} wine={wine} />)}
        </ul>
      ) : null}
      {list && refused ? (
        <div className="mt-md grid justify-items-start gap-sm">
          <p role="alert" className="text-control text-risk-ink">{refused.message}</p>
          <WayOn refused={refused} retry={() => { awaited.current = count; found.retry(); }} />
        </div>
      ) : null}
      {list?.next && !refused ? <PressButton className="mt-md" busy={isGoingOn} onClick={() => { awaited.current = count; found.more(); }}>Show more</PressButton> : null}
    </section>
  );
}
