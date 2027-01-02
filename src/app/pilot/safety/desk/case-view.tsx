"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import { WrittenText } from "@/components/terroir-ui/written-text";
import { REASONS, type ReportedItem, type SafetyRead } from "@/domains/pilot/safety/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { photoSource } from "../../media/photo";
import { producerHref } from "../../producers/producer-words";
import { CARD } from "../../setup/setup-api";
import { focusIsFree } from "../free-focus";
import { SafetyList } from "../safety-list";
import { because, capital, when } from "../safety-words";
import styles from "../safety.module.css";
import { Moved, usePressGuard, useSettledPress } from "../settled-press";
import { Failed, NotRead } from "../signed-in-only";
import { useSafetyPages } from "../use-safety-pages";
import { DecideForm } from "./decide-form";
import { ACTION_LABELS, caseTitle, deskUrl, howLong, personUrl, rulingWords, runningWords, STATE, whyNoWay, type DeskState } from "./desk-words";
import { useClosed, useDecision } from "./use-decision";

type Case = SafetyRead<"case">;
/** As many versions as the port sends. */
const MOST_COPIES = 20;

/** One case: what was reported, why, and what was decided so far. It never says who reported it. */
export function CaseView({ item, from, accountId, check, held, heard, least, onOutcome, onShown, onRead }: {
  item: ReportedItem; /** The list it was opened from. */ from: DeskState; accountId: string; check: number; /** Nobody sees the page, while the account is checked. */ held: boolean;
  /** Grows with each late answer to a decision. Also one about another case can change this one: it may have suspended the same person. */ heard: number;
  /** How many decisions it has at least, after those that this person had saved here. */ least: number;
  onOutcome: Parameters<typeof useDecision>[0]["onOutcome"]; /** This person can see the case now. */ onShown: () => void; onRead: Parameters<typeof useClosed>[1];
}) {
  const list = useSafetyPages({ view: "case", item }, accountId, `${check} ${heard}`);
  useClosed(list, onRead);
  const found = list.value;
  const top = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = found !== null;
  /** What was saved here last, and how many decisions the case has with that one. The words go when another one is sent. */
  const [saved, setSaved] = useState({ count: 0, words: "", made: 0 });
  const [toTop, setToTop] = useState(0);
  const waits = useRef(false);
  const { moved, settledPress } = usePressGuard();
  // Each of these brings something else under the finger, also the page that comes back after a check of the account.
  useLayoutEffect(() => { moved(); }, [moved, found, list.problem, toTop, check]);
  // The way back stands above the case, so a case that comes in doesn't move it.
  const link = useRef<HTMLAnchorElement>(null);
  const settledLink = useSettledPress(`${check} ${toTop} ${list.problem?.code}`);
  const settled = (event: MouseEvent) => (link.current?.contains(event.target as Node) ? settledLink : settledPress)(event);

  // Until the case with the decision in it is here, nothing is said about its state and no other decision is asked for.
  const old = found !== null && found.seen.decisions < saved.made;
  const deciding = useDecision({
    found: old ? null : found, list, accountId, held, onOutcome,
    onSend: () => setSaved((last) => ({ ...last, words: "" })),
    onSaved: (action, made) => {
      setSaved(({ count }) => ({ count: count + 1, words: `Saved: ${ACTION_LABELS[action].toLowerCase()}.`, made }));
      readAgain();
    },
  });

  /** Brings the top of the page with it. A page that is hidden, while the account is checked, takes no focus: then it has to wait. */
  const toHeading = useCallback(() => {
    const place = heading.current ?? top.current;
    waits.current = Boolean(place?.closest("[hidden]"));
    place?.focus();
  }, []);
  function readAgain() {
    setToTop((count) => count + 1);
    toHeading();
    void list.read("all");
  }

  const shown = useRef(onShown);
  useEffect(() => { shown.current = onShown; });
  // A tab in the background is held as soon as the person is back.
  useEffect(() => { if (loaded && !held && document.visibilityState === "visible") shown.current(); }, [loaded, held]);
  // The person may have gone to the link while the case was loading.
  useEffect(() => { if (loaded && focusIsFree(null, top.current)) toHeading(); }, [loaded, toHeading]);
  useEffect(() => { if (waits.current) toHeading(); }, [check, toHeading]);

  // The first in both, so that the link stays the same one when the case comes.
  const back = <Link ref={link} href={deskUrl(from)} className="inline-flex min-h-11 items-center text-control font-semibold underline focus-ring">All cases</Link>;
  if (found === null) {
    return (
      <Moved value={moved}>
        <div className="grid gap-md" onClickCapture={settled}>
          <div ref={top} tabIndex={-1} className="focus-ring">
            {back}
            <p role="status" className="mt-sm text-control font-semibold empty:hidden">{deciding.doubted ?? saved.words}</p>
            <div className="mt-md grid justify-items-start">
              {list.problem === null ? <p role="status" className="text-control text-ink-soft">Loading…</p> : <NotRead problem={list.problem} onRetry={readAgain} />}
            </div>
          </div>
        </div>
      </Moved>
    );
  }
  const reports = list.rows ?? [], noWay = whyNoWay(found);
  // Said at the top, because it is about all of the case and not only its reports.
  const unread = list.problem?.task === "all" ? list.problem : null;
  const stale = ["This case may be out of date.", unread?.words].filter(Boolean).join(" ");
  return (
    <Moved value={moved}>
      <div className="grid gap-md" onClickCapture={settled}>
        <div ref={top} tabIndex={-1} className="focus-ring">
          {back}
          <h2 ref={heading} tabIndex={-1} className="mt-xs font-serif text-heading-sm wrap-anywhere focus-ring">{caseTitle(found)}</h2>
          <p className="text-control text-ink-soft">{found.about ? `@${found.about.handle}. ` : ""}{old ? "" : STATE[found.itemState]}</p>
          {found.writtenAs ? <WrittenAs page={found.writtenAs} /> : null}
          <p role="status" className="mt-xs text-control font-semibold empty:hidden">{saved.words}{!old && saved.words && found.seen.decisions > saved.made ? " Something else was decided after it." : ""}</p>
          <p role="status" className="mt-xs text-control text-ink-soft empty:hidden">{list.task === "all" ? "Reading the case again…" : ""}</p>
          {list.stale ? <div className="mt-sm"><Failed words={stale} onRetry={readAgain} /></div> : null}
        </div>
        {!old && found.suspensions.length > 0 ? <Suspended running={found.suspensions} /> : null}
        {noWay ? <p className="text-control text-ink-soft">{noWay}</p>
          : found.about ? <Link href={personUrl(found.about.memberId, from)} className="inline-flex min-h-11 items-center justify-self-start text-control font-semibold underline focus-ring">Posts and comments by this person</Link> : null}
        <Copies copies={found.copies} />
        <SafetyList title="Reports" empty="There are none." older="Show later reports" list={unread ? { ...list, problem: null } : list}>
          {(row) => (
            <>
              <p className="font-medium">{REASONS[row.reason]}</p>
              {row.note === null ? null : <WrittenText text={`“${row.note}”`} className={`${styles.written} mt-xs`} />}
              <p className="text-ink-soft">Reported {when(row.at)}.{old ? "" : row.open ? " Open" : " Closed"}</p>
            </>
          )}
        </SafetyList>
        <Decisions decisions={found.decisions} />
        {old ? null : (
          <DecideForm
            key={saved.count} found={found} deciding={deciding} shown={{ all: reports.length, open: reports.filter((row) => row.open).length }}
            changed={list.changed || found.seen.decisions < least} check={check} onAgain={readAgain}
          />
        )}
      </div>
    </Moved>
  );
}

/** Readers see the page and not the person, so a moderator can look at the page too. Words like these in a copy are only what somebody wrote. */
function WrittenAs({ page: { pageId, name } }: { page: NonNullable<Case["writtenAs"]> }) {
  const href = producerHref(pageId);
  return (
    <p className="text-control">
      Written as a producer’s page: <Link href={href} onClick={guarded(href)} className="inline-flex min-h-11 items-center font-semibold underline wrap-anywhere focus-ring"><bdi>{name}</bdi></Link>
    </p>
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
        {/* No two versions are the same. The time of one is that of its last report, so it changes. */}
        {copies.toReversed().map(({ at, text, photoIds }) => (
          <li key={JSON.stringify([text, photoIds])} className="mt-sm border-t border-rule pt-sm text-control">
            <p className="text-ink-soft">As it was when it was reported {when(at)}</p>
            {/* A tasting note can be stars alone, and a post a photo. In some copies a line starts with what it is, such as "Note:", so a long line must not look like two. */}
            {text === "" ? <p className="mt-xs">It had no words.</p> : <blockquote className="mt-xs"><WrittenText text={text} className={styles.written} isByLine /></blockquote>}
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
