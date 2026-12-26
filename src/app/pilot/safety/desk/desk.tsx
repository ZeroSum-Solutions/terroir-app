"use client";

import { useLayoutEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { reportedItemSchema, type ReportedItem } from "@/domains/pilot/safety/port";

import { SafetyList } from "../safety-list";
import { when } from "../safety-words";
import styles from "../safety.module.css";
import { Moved, usePressGuard, useSettledPress } from "../settled-press";
import { Refused, SignedInOnly } from "../signed-in-only";
import { useSafetyPages } from "../use-safety-pages";
import { CaseView } from "./case-view";
import { caseTitle, caseUrl, DESK, reasonsWords, STATE } from "./desk-words";

const VIEWS = {
  open: { href: DESK, label: "Open", title: "Open cases", empty: "Nothing waits for you.", older: "Show later cases" },
  decided: { href: `${DESK}?state=decided`, label: "Decided", title: "Decided cases", empty: "There are no decided cases here.", older: "Show earlier cases" },
} as const;

/** The list of cases, or the one case that the address names. The server decides who may read either. */
export function Desk() {
  const params = useSearchParams();
  const item = reportedItemSchema.safeParse({ kind: params.get("kind"), id: params.get("id") }).data;
  const state = params.get("state") === "decided" ? "decided" : "open";
  /** What became of a decision whose case was left before the answer came. It goes with the next step. */
  const [late, setLate] = useState<{ count: number; about: { accountId: string; item: ReportedItem; words: string; saved: boolean } | null }>({ count: 0, about: null });
  const where = params.toString();
  const [shownAt, setShownAt] = useState(where);
  if (shownAt !== where) {
    setShownAt(where);
    setLate({ ...late, about: null });
  }
  const settledPress = useSettledPress(late.about);
  return (
    <SignedInOnly why="Sign in to open the desk.">
      {(accountId, check) => (
        <div onClickCapture={settledPress}>
          {late.about?.accountId === accountId ? <Late {...late.about} /> : null}
          {item ? (
            <CaseView
              key={`${accountId} ${item.kind} ${item.id}`} item={item} accountId={accountId} check={check}
              onLeft={(on, words, saved) => setLate(({ count }) => ({ count: count + 1, about: { accountId, item: on.item, words, saved } }))}
            />
          ) : <Cases key={accountId} state={state} accountId={accountId} check={`${check} ${late.count}`} />}
        </div>
      )}
    </SignedInOnly>
  );
}

function Late({ item, words, saved }: { item: ReportedItem; words: string; saved: boolean }) {
  if (saved) return <p role="status" className="mb-md text-control font-semibold">{words}</p>;
  return (
    <div role="alert" className={`${styles.problem} mb-md text-control`}>
      <p>{words}</p>
      <Link href={caseUrl(item)} className="inline-flex min-h-11 items-center font-semibold underline focus-ring">Open the case</Link>
    </div>
  );
}

function Cases({ state, accountId, check }: { state: keyof typeof VIEWS; accountId: string; /** Another value when the list may be out of date. */ check: string }) {
  const list = useSafetyPages({ view: "desk", state }, accountId, check);
  const { title, empty, older } = VIEWS[state];
  const { moved, settledPress } = usePressGuard();
  // The page that comes back after a check of the account counts too.
  useLayoutEffect(() => { moved(); }, [moved, check]);
  // Someone who may not open the desk reads why, and no list.
  if (list.rows === null && list.problem && list.problem.code !== "unknown") return <Refused words={list.problem.words} />;
  return (
    <Moved value={moved}>
      <div className="grid gap-md" onClickCapture={settledPress}>
        <nav aria-label="Cases" className="flex gap-xs">
          {Object.entries(VIEWS).map(([key, view]) => (
            <Link
              key={key} href={view.href} aria-current={key === state ? "page" : undefined}
              className="inline-flex min-h-11 items-center rounded-pill border border-rule-strong px-md text-control font-semibold focus-ring aria-[current]:bg-surface-inverse aria-[current]:text-on-inverse"
            >
              {view.label}
            </Link>
          ))}
        </nav>
        <SafetyList title={title} empty={empty} older={older} list={list} rowKey={(row) => `${row.item.kind} ${row.item.id}`}>
          {(row) => (
            <>
              <Link href={caseUrl(row.item)} className="inline-flex min-h-11 min-w-11 items-center font-medium underline wrap-anywhere focus-ring">{caseTitle(row)}</Link>
              <p>{reasonsWords(row.reasons)}</p>
              <p className="text-ink-soft">
                {row.openReports > 0 ? `${row.openReports} open ${row.openReports === 1 ? "report" : "reports"}, the first ${when(row.firstAt)}.` : `Last reported ${when(row.lastAt)}.`}
                {row.itemState === "visible" ? "" : ` ${STATE[row.itemState]}`}
              </p>
            </>
          )}
        </SafetyList>
      </div>
    </Moved>
  );
}
