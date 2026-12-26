"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import { REASONS, type ReportedItem, type SafetyRead } from "@/domains/pilot/safety/port";

import { photoSource } from "../../media/photo";
import { CARD } from "../../setup/setup-api";
import { focusIsFree } from "../free-focus";
import { SafetyList } from "../safety-list";
import { because, capital, when } from "../safety-words";
import styles from "../safety.module.css";
import { Moved, usePressGuard } from "../settled-press";
import { Failed, NotRead } from "../signed-in-only";
import { useSafetyPages } from "../use-safety-pages";
import { caseTitle, deskUrl, howLong, rulingWords, runningWords, STATE, type DeskState } from "./desk-words";

type Case = SafetyRead<"case">;
/** As many versions as the port sends. */
const MOST_COPIES = 20;

/** One case: what was reported, why, and what was decided so far. It never says who reported it. */
export function CaseView({ item, from, accountId, check }: { item: ReportedItem; /** The list it was opened from. */ from: DeskState; accountId: string; check: number }) {
  const list = useSafetyPages({ view: "case", item }, accountId, check);
  const found = list.value;
  const top = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = found !== null;
  // The person may have gone to the link while the case was loading.
  useEffect(() => { if (loaded && (focusIsFree() || document.activeElement === top.current)) heading.current?.focus(); }, [loaded]);
  function readAgain() {
    // The button that was pressed goes.
    (heading.current ?? top.current)?.focus();
    void list.read("all");
  }
  const { moved, settledPress } = usePressGuard();
  // Opening a case, and each case that is not the one before, brings something else under the finger.
  const drawn = JSON.stringify(found);
  useLayoutEffect(() => { moved(); }, [moved, drawn, list.problem, check]);

  // The first in both, so that the link stays the same one when the case comes.
  const back = <Link href={deskUrl(from)} className="inline-flex min-h-11 items-center text-control font-semibold underline focus-ring">All cases</Link>;
  if (found === null) {
    return (
      <Moved value={moved}>
        <div className="grid gap-md" onClickCapture={settledPress}>
          <div ref={top} tabIndex={-1} className="focus-ring">
            {back}
            <div className="mt-md grid justify-items-start">
              {list.problem === null ? <p role="status" className="text-control text-ink-soft">Loading…</p> : <NotRead problem={list.problem} onRetry={readAgain} />}
            </div>
          </div>
        </div>
      </Moved>
    );
  }
  // Said at the top, because it is about all of the case and not only its reports.
  const old = list.problem?.task === "all" ? list.problem : null;
  return (
    <Moved value={moved}>
      <div className="grid gap-md" onClickCapture={settledPress}>
        <div ref={top} tabIndex={-1} className="focus-ring">
          {back}
          <h2 ref={heading} tabIndex={-1} className="mt-xs font-serif text-heading-sm wrap-anywhere focus-ring">{caseTitle(found)}</h2>
          <p className="text-control text-ink-soft">{found.about ? `@${found.about.handle}. ` : ""}{STATE[found.itemState]}</p>
          {old ? <div className="mt-sm"><Failed words={`This case may be out of date. ${old.words}`} onRetry={readAgain} /></div> : null}
        </div>
        {found.suspensions.length > 0 ? <Suspended running={found.suspensions} /> : null}
        <Copies copies={found.copies} />
        <SafetyList title="Reports" empty="There are none." older="Show later reports" list={old ? { ...list, problem: null } : list}>
          {(row) => (
            <>
              <p className="font-medium">{REASONS[row.reason]}</p>
              {row.note === null ? null : <p className={`${styles.written} mt-xs`}>“{row.note}”</p>}
              <p className="text-ink-soft">Reported {when(row.at)}. {row.open ? "Open" : "Closed"}</p>
            </>
          )}
        </SafetyList>
        <Decisions decisions={found.decisions} />
      </div>
    </Moved>
  );
}

function Suspended({ running }: { running: Case["suspensions"] }) {
  return (
    <section className="rounded-card border border-risk-ink bg-risk-wash p-md text-control text-risk-ink">
      <p>{runningWords(running)}{running.length === 1 ? ` ${because(running[0].rule)}` : ""}</p>
      {running.length === 1 ? null : <ul className="mt-xs">{running.map(({ at, rule, until }) => <li key={at}>{capital(howLong(until))}. {because(rule)}</li>)}</ul>}
    </section>
  );
}

/** The newest version first: it is the one most likely to be up now. */
function Copies({ copies }: Pick<Case, "copies">) {
  return (
    <section aria-labelledby="case-copies" className={CARD}>
      <h2 id="case-copies" className="font-serif text-subheading">What was reported</h2>
      <ul>
        {copies.toReversed().map(({ at, text, photoIds }) => (
          <li key={at} className="mt-sm border-t border-rule pt-sm text-control">
            <p className="text-ink-soft">As it was when it was reported {when(at)}</p>
            <blockquote className={`${styles.written} mt-xs`}>{text}</blockquote>
            {photoIds.length === 0 ? null : <Photos ids={photoIds} />}
          </li>
        ))}
      </ul>
      {copies.length < MOST_COPIES ? null : <p className="mt-sm border-t border-rule pt-sm text-control text-ink-soft">Only the newest {MOST_COPIES} versions are shown here.</p>}
    </section>
  );
}

/** Closed at first, because a reported photo can be hard to look at. Nothing of it is asked for before somebody opens this. */
function Photos({ ids }: { ids: string[] }) {
  const [opened, setOpened] = useState(false);
  return (
    <details className="mt-sm" onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
      <summary className="min-h-11 cursor-pointer py-sm font-semibold">{ids.length === 1 ? "Show the photo" : `Show ${ids.length} photos`}</summary>
      {opened ? ids.map((id, index) => <ReportedPhoto key={id} id={id} name={ids.length === 1 ? "The reported photo" : `Reported photo ${index + 1} of ${ids.length}`} />) : null}
    </details>
  );
}

/** What the photo shows stands in the words of its version. */
function ReportedPhoto({ id, name }: { id: string; name: string }) {
  const place = useRef<HTMLDivElement>(null);
  const [lost, setLost] = useState(false);
  function retry() {
    // The button that was pressed goes.
    place.current?.focus({ preventScroll: true });
    setLost(false);
  }
  return (
    <div ref={place} tabIndex={-1} className="mt-sm rounded-card focus-ring">
      <p role="status" className="empty:hidden">{lost ? `${name} can’t be shown right now.` : ""}</p>
      {lost ? <PressButton className="mt-sm" onClick={retry}>Try again</PressButton> : (
        // The bytes are private to this moderator, so they never go through an image service.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photoSource(id)} alt={name} loading="lazy" referrerPolicy="no-referrer" onError={() => setLost(true)} className="h-auto max-w-full rounded-card" />
      )}
    </div>
  );
}

function Decisions({ decisions }: Pick<Case, "decisions">) {
  if (decisions.length === 0) return null;
  return (
    <section aria-labelledby="case-decisions" className={CARD}>
      <h2 id="case-decisions" className="font-serif text-subheading">Decisions so far</h2>
      <ul>
        {decisions.toReversed().map((ruling) => (
          <li key={ruling.decisionId} className="mt-sm border-t border-rule pt-sm text-control">
            <p className="font-medium">{rulingWords(ruling)}</p>
            {ruling.rule === null ? null : <p>{because(ruling.rule)}</p>}
            <p className={`${styles.written} mt-xs`}>“{ruling.note}”</p>
            <p className="text-ink-soft">{ruling.by ? <bdi>{ruling.by.displayName}</bdi> : "A moderator whose profile is closed"}, {when(ruling.at)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
