"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import { REASONS, type ReportedItem, type SafetyRead } from "@/domains/pilot/safety/port";

import { photoSource } from "../../media/photo";
import { CARD } from "../../setup/setup-api";
import { SafetyList } from "../safety-list";
import { because, when } from "../safety-words";
import styles from "../safety.module.css";
import { Failed, Refused } from "../signed-in-only";
import { Moved, usePressGuard } from "../settled-press";
import { useSafetyPages } from "../use-safety-pages";
import { DecideForm } from "./decide-form";
import { ACTION_LABELS, caseTitle, DESK, rulingWords, runningWords, STATE } from "./desk-words";
import { useDecision } from "./use-decision";

type Case = SafetyRead<"case">;
/** As many versions as the port sends. */
const MOST_COPIES = 20;

/** One case: what was reported, why, and what was decided so far. It never says who reported it. */
export function CaseView({ item, accountId, check }: { item: ReportedItem; accountId: string; check: number }) {
  const list = useSafetyPages({ view: "case", item }, accountId, check);
  const found = list.value;
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = found !== null;
  /** What was saved here last, the case as it was then, and how many decisions it has with that one. */
  const [saved, setSaved] = useState<{ count: number; words: string; on: Case | null; made: number }>({ count: 0, words: "", on: null, made: 0 });
  const [toTop, setToTop] = useState(0);
  const newest = useRef(found);
  const waits = useRef(false);
  const { moved, settledPress } = usePressGuard();
  // Each of these brings something else under the finger, also the page that comes back after a check of the account.
  useLayoutEffect(() => { moved(); }, [moved, found, toTop, check]);
  useEffect(() => { newest.current = found; }, [found]);

  // Until the case with the decision in it is here, nothing is said about its state and no other decision is asked for.
  const old = saved.on === found;
  const deciding = useDecision({
    found: old ? null : found, accountId, onClosed: list.refuse,
    onSaved: (action, made) => {
      setSaved(({ count }) => ({ count: count + 1, words: `Saved: ${ACTION_LABELS[action].toLowerCase()}.`, on: newest.current, made }));
      readAgain();
    },
  });

  /** Brings the top of the page with it. A page that is hidden, while the account is checked, takes no focus: then it has to wait. */
  const toHeading = useCallback(() => {
    waits.current = Boolean(heading.current?.closest("[hidden]"));
    heading.current?.focus();
  }, []);
  function readAgain() {
    setToTop((count) => count + 1);
    toHeading();
    void list.read("all");
  }

  useEffect(() => { if (loaded) toHeading(); }, [loaded, toHeading]);
  useEffect(() => { if (waits.current) toHeading(); }, [check, toHeading]);

  const back = <Link href={DESK} className="inline-flex min-h-11 items-center text-control font-semibold underline focus-ring">All cases</Link>;
  if (found === null) {
    return (
      <div className="grid justify-items-start gap-md">
        {back}
        <p role="status" className="text-control font-semibold empty:hidden">{saved.words}</p>
        {list.problem === null ? <p role="status" className="text-control text-ink-soft">Loading…</p>
          : list.problem.code === "unknown" ? <Failed words={list.problem.words} onRetry={() => void list.read("all")} />
            : <Refused words={list.problem.words} />}
      </div>
    );
  }
  const reports = list.rows ?? [];
  return (
    <Moved value={moved}>
      <div className="grid gap-md" onClickCapture={settledPress}>
        <div>
          {back}
          <h2 ref={heading} tabIndex={-1} className="mt-xs font-serif text-heading-sm wrap-anywhere focus-ring">{caseTitle(found)}</h2>
          <p className="text-control text-ink-soft">{found.about ? `@${found.about.handle}. ` : ""}{old ? "" : STATE[found.itemState]}</p>
          <p role="status" className="mt-xs text-control font-semibold empty:hidden">{saved.words}{!old && saved.count > 0 && found.seen.decisions > saved.made ? " Something else was decided after it." : ""}</p>
        </div>
        {(old ? [] : found.suspensions).map((running) => (
          <p key={running.at} className="rounded-card border border-risk-ink bg-risk-wash p-md text-control text-risk-ink">{runningWords(running)} {because(running.rule)}</p>
        ))}
        <Copies copies={found.copies} />
        <SafetyList title="Reports" empty="There are none." older="Show later reports" list={list} rowKey={(row) => row.reportId}>
          {(row) => (
            <>
              <p className="font-medium">{REASONS[row.reason]}</p>
              {row.note === null ? null : <p className={`${styles.written} mt-xs`}>“{row.note}”</p>}
              <p className="text-ink-soft">Reported {when(row.at)}.{old ? "" : row.open ? " Open" : " Closed"}</p>
            </>
          )}
        </SafetyList>
        <Decisions decisions={found.decisions} />
        {old ? null : (
          <DecideForm
            key={saved.count} found={found} deciding={deciding} shown={{ all: reports.length, open: reports.filter((row) => row.open).length }}
            changed={list.changed} onAgain={() => { deciding.settle(); readAgain(); }}
          />
        )}
      </div>
    </Moved>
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
            {photoIds.length === 0 ? null : (
              // Closed at first, because a reported photo can be hard to look at.
              <details className="mt-sm">
                <summary className="min-h-11 cursor-pointer py-sm font-semibold">{photoIds.length === 1 ? "Show the photo" : `Show ${photoIds.length} photos`}</summary>
                {photoIds.map((id, index) => <ReportedPhoto key={id} id={id} name={photoIds.length === 1 ? "The reported photo" : `Reported photo ${index + 1} of ${photoIds.length}`} />)}
              </details>
            )}
          </li>
        ))}
      </ul>
      {copies.length < MOST_COPIES ? null : <p className="mt-sm border-t border-rule pt-sm text-control text-ink-soft">Only the newest {MOST_COPIES} versions are shown here.</p>}
    </section>
  );
}

/** What the photo shows stands in the words of its version. */
function ReportedPhoto({ id, name }: { id: string; name: string }) {
  const [lost, setLost] = useState(false);
  if (lost) {
    return (
      <div className="mt-sm grid justify-items-start gap-sm rounded-card bg-surface-sunken p-md">
        <p role="status">{name} can’t be shown right now.</p>
        <PressButton onClick={() => setLost(false)}>Try again</PressButton>
      </div>
    );
  }
  // The bytes are private to this moderator, so they never go through an image service.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={photoSource(id)} alt={name} loading="lazy" referrerPolicy="no-referrer" onError={() => setLost(true)} className="mt-sm h-auto max-w-full rounded-card" />;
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
