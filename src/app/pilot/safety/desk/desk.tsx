"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { PressButton } from "@/components/terroir-ui/press-button";
import { reportedItemSchema } from "@/domains/pilot/safety/port";

import { SafetyList } from "../safety-list";
import { mayPass } from "../safety-api";
import styles from "../safety.module.css";
import { Moved, usePressGuard, useSettledPress } from "../settled-press";
import { NotRead, SignedInOnly } from "../signed-in-only";
import { useSafetyPages } from "../use-safety-pages";
import { CaseView } from "./case-view";
import { caseTitle, caseUrl, deskUrl, leftWords, reasonsWords, reportsWords, sameItem, STATE, type DeskState } from "./desk-words";
import type { Left } from "./use-decision";

const VIEWS = {
  open: { label: "Open", title: "Open cases", empty: "Nothing waits for you.", older: "Show later cases" },
  decided: { label: "Decided", title: "Decided cases", empty: "There are no decided cases here.", older: "Show earlier cases" },
} as const;

type News = Left & { count: number; accountId: string };

/** The list of cases, or the one case that the address names. The server decides who may read either. */
export function Desk() {
  const params = useSearchParams();
  const item = reportedItemSchema.safeParse({ kind: params.get("kind"), id: params.get("id") }).data;
  const state = params.get("state") === "decided" ? "decided" : "open";
  /** What became of decisions whose case was left before the answer came. */
  const [late, setLate] = useState<{ count: number; news: News[] }>({ count: 0, news: [] });
  const isOpen = ({ on }: News) => sameItem(on.item, item);
  const where = params.toString();
  const [shownAt, setShownAt] = useState(where);
  if (shownAt !== where) {
    setShownAt(where);
    // What was saved is news until the next step. Anything else stays until its case is opened, or the person closes it.
    setLate({ ...late, news: late.news.filter((one) => one.refused !== null && !isOpen(one)) });
  }
  const settledPress = useSettledPress(late);
  const place = useRef<HTMLDivElement>(null);
  function close(closed: News) {
    // The button that was pressed goes.
    place.current?.focus({ preventScroll: true });
    setLate(({ count, news }) => ({ count, news: news.filter((one) => one !== closed) }));
  }
  return (
    <SignedInOnly why="Sign in to open the desk.">
      {(accountId, check) => {
        const mine = late.news.filter((one) => one.accountId === accountId), about = mine.filter(isOpen);
        const words = (one: News) => <p className="font-semibold">{leftWords(one, item)}</p>;
        const way = (one: News) => (isOpen(one) ? null : <Link href={caseUrl(one.on.item, "open")} className="inline-flex min-h-11 items-center font-semibold underline focus-ring">Open the case</Link>);
        return (
          <div ref={place} tabIndex={-1} className="focus-ring" onClickCapture={settledPress}>
            <div role="status" className="text-control">
              {mine.map((one) => (one.refused === null ? <div key={one.count} className="mb-md">{words(one)}{way(one)}</div> : null))}
            </div>
            <div className="mb-md grid gap-sm empty:hidden">
              {mine.map((one) => (one.refused === null ? null : (
                <div key={one.count} role="alert" className={`${styles.problem} text-control`}>
                  {words(one)}
                  <div className="mt-xs flex flex-wrap items-center gap-md">{way(one)}<PressButton onClick={() => close(one)}>Close</PressButton></div>
                </div>
              )))}
            </div>
            {item ? (
              <CaseView
                key={`${accountId} ${item.kind} ${item.id}`} item={item} from={state} accountId={accountId} check={`${check} ${about.at(-1)?.count}`}
                made={Math.max(0, ...about.map(({ refused, on }) => (refused === null ? on.seen.decisions + 1 : 0)))}
                onLeft={(left) => setLate(({ count, news }) => ({ count: count + 1, news: [...news, { ...left, count: count + 1, accountId }] }))}
              />
            ) : <Cases key={accountId} state={state} accountId={accountId} check={`${check} ${late.count}`} />}
          </div>
        );
      }}
    </SignedInOnly>
  );
}

function Cases({ state, accountId, check }: { state: DeskState; accountId: string; /** Another value when the list may be out of date. */ check: string }) {
  const list = useSafetyPages({ view: "desk", state }, accountId, check);
  const { title, empty, older } = VIEWS[state];
  const { moved, settledPress } = usePressGuard();
  // The page that comes back after a check of the account counts too.
  useLayoutEffect(() => { moved(); }, [moved, check]);
  // The two links stand above the list, so nothing that happens in it moves them.
  const settledChoice = useSettledPress(check);
  // Someone who may not open the desk reads why, and no list.
  if (list.rows === null && list.problem && !mayPass(list.problem.code)) return <NotRead problem={list.problem} onRetry={() => void list.read("all")} />;
  return (
    <Moved value={moved}>
      <div className="grid gap-md">
        <nav aria-label="Cases" className="flex gap-xs" onClickCapture={settledChoice}>
          {(["open", "decided"] as const).map((key) => (
            <Link
              key={key} href={deskUrl(key)} aria-current={key === state ? "page" : undefined}
              className={`${styles.choice} inline-flex min-h-11 items-center rounded-pill border border-rule-strong px-md text-control font-semibold focus-ring aria-[current]:bg-surface-inverse aria-[current]:text-on-inverse`}
            >
              {VIEWS[key].label}
            </Link>
          ))}
        </nav>
        <div onClickCapture={settledPress}>
          <SafetyList title={title} empty={empty} older={older} list={list}>
            {(row) => (
              <>
                <Link href={caseUrl(row.item, state)} className="inline-flex min-h-11 min-w-11 items-center font-medium underline wrap-anywhere focus-ring">{caseTitle(row)}</Link>
                <p>{reasonsWords(row.reasons)}</p>
                <p className="text-ink-soft">{reportsWords(row)}{row.itemState === "visible" ? "" : ` ${STATE[row.itemState]}`}</p>
              </>
            )}
          </SafetyList>
        </div>
      </div>
    </Moved>
  );
}
