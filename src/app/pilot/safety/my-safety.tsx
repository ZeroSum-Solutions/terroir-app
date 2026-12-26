"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import Link from "next/link";

import { REASONS, type SafetyRead } from "@/domains/pilot/safety/port";

import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { DESK } from "./desk/desk-words";
import { HeldPeople } from "./held-people";
import { readSafety, type Refused } from "./safety-api";
import { SafetyList } from "./safety-list";
import styles from "./safety.module.css";
import { aKind, because, capital, noticeWords, OUTCOMES, suspensionWords, when } from "./safety-words";
import { Moved, usePressGuard } from "./settled-press";
import { Failed, SignedInOnly } from "./signed-in-only";
import { useRecheckOnce, useSafetyPages } from "./use-safety-pages";

/** The signed-in person's own blocks, mutes, reports, and what moderators decided about them. */
export function MySafety() {
  return (
    <SignedInOnly why="Sign in to see who you blocked and what you reported.">
      {(accountId, check) => <Mine key={accountId} accountId={accountId} check={check} />}
    </SignedInOnly>
  );
}

function Mine({ accountId, check }: { accountId: string; check: number }) {
  const [standing, setStanding] = useState<SafetyRead<"standing"> | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [again, setAgain] = useState(0);
  const recheck = useRecheckOnce();
  const { moved, settledPress } = usePressGuard();
  // The page that comes back after a check of the account counts too.
  useLayoutEffect(() => { moved(); }, [moved, standing, refused, check]);

  // First, so that a person who can't use this part yet reads that once and not once for each list.
  useEffect(() => {
    const stop = new AbortController();
    void readSafety({ view: "standing" }, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      // After no answer the old one stays, and the page says that it may be old. After a refusal it goes.
      if (sent.ok) setStanding(sent.value);
      else if (sent.code !== "unknown") setStanding(null);
      setRefused(sent.ok ? null : sent);
      recheck(sent.ok ? null : sent.code);
    }, () => undefined);
    return () => stop.abort();
  }, [accountId, check, again, recheck]);

  if (refused?.code === "PEOPLE_NOT_JOINED") {
    return (
      <section className={CARD}>
        <p className="text-control">{refused.words}</p>
        <Link href="/pilot/people/join" className={`mt-md ${PRIMARY_LINK}`}>Join</Link>
      </section>
    );
  }
  if (refused?.code === "not_ready") return <p className="text-control text-ink-soft">{refused.words}</p>;
  const failed = refused ? <Failed words={refused.words} onRetry={() => { setRefused(null); setAgain((value) => value + 1); }} /> : null;
  if (standing === null && failed) return failed;
  if (standing === null) return <p role="status" className="text-control text-ink-soft">Loading…</p>;
  return (
    <Moved value={moved}>
      <div className="grid gap-lg" onClickCapture={settledPress}>
        {failed}
        {standing.moderator ? <Link href={DESK} className="inline-flex min-h-11 items-center justify-self-start text-control font-semibold underline focus-ring">Open the moderation desk</Link> : null}
        {standing.suspension ? (
          <section className="rounded-card border border-risk-ink bg-risk-wash p-md text-control text-risk-ink">
            <h2 className="font-semibold">{suspensionWords(standing.suspension)}</h2>
            <p className="mt-xs">{because(standing.suspension.rule)} You can still read, export your data and leave.</p>
          </section>
        ) : null}
        <HeldPeople view="blocks" accountId={accountId} check={check} />
        <HeldPeople view="mutes" accountId={accountId} check={check} />
        <Reports accountId={accountId} check={check} />
        <Notices accountId={accountId} check={check} />
      </div>
    </Moved>
  );
}

function Reports({ accountId, check }: { accountId: string; check: number }) {
  const list = useSafetyPages({ view: "reports" }, accountId, check);
  return (
    <SafetyList
      title="Your reports" about="What you reported, and what came of it." empty="You haven’t reported anything." older="Show earlier reports"
      list={list} rowKey={(row) => row.reportId}
    >
      {(row) => (
        <>
          <p className="font-medium">{capital(aKind(row.kind))}: {REASONS[row.reason].toLowerCase()}</p>
          {row.note === null ? null : <p className={`${styles.written} mt-xs`}>“{row.note}”</p>}
          <p className="mt-xs">{OUTCOMES[row.outcome]}</p>
          <p className="text-ink-soft">Reported {when(row.at)}{row.decidedAt === null ? "" : `. Closed ${when(row.decidedAt)}`}</p>
        </>
      )}
    </SafetyList>
  );
}

function Notices({ accountId, check }: { accountId: string; check: number }) {
  const list = useSafetyPages({ view: "notices" }, accountId, check);
  return (
    <SafetyList
      title="Decisions about you" empty="There are none."
      about="If a moderator hides something you wrote, warns you or suspends you, it is listed here. What is decided about a club, an event, a lesson or a page is not."
      older="Show earlier decisions" list={list} rowKey={(row) => row.decisionId}
    >
      {(row) => (
        <>
          <p className="font-medium">{noticeWords(row)}</p>
          {row.rule === null ? null : <p className="mt-xs">{because(row.rule)}</p>}
          <p className="text-ink-soft">Decided {when(row.at)}</p>
        </>
      )}
    </SafetyList>
  );
}
