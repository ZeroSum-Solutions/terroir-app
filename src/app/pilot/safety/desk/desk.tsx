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
import { caseTitle, caseUrl, deskUrl, newsOf, reasonsWords, reportsWords, sameItem, STATE, type DeskState } from "./desk-words";
import { useShut, type Outcome } from "./use-decision";

const VIEWS = {
  open: { label: "Open", title: "Open cases", empty: "Nothing waits for you.", older: "Show later cases" },
  decided: { label: "Decided", title: "Decided cases", empty: "There are no decided cases here.", older: "Show earlier cases" },
} as const;

type Kept = Outcome & { count: number; accountId: string };

/** The list of cases, or the one case that the address names. The server decides who may read either. */
export function Desk() {
  const params = useSearchParams();
  const item = reportedItemSchema.safeParse({ kind: params.get("kind"), id: params.get("id") }).data;
  const state = params.get("state") === "decided" ? "decided" : "open";
  /** What became of the decisions made here. `heard` grows with each answer that came late: what is on the page then may be out of date. */
  const [{ heard, count, kept }, setOutcomes] = useState<{ heard: number; count: number; kept: Kept[] }>({ heard: 0, count: 0, kept: [] });
  /** The server answers that this person may not open the desk. No name of a case stands above that. */
  const [shut, setShut] = useState(false);
  const where = params.toString();
  /** How many outcomes there were when this address was opened. */
  const [opened, setOpened] = useState({ where, count: 0 });
  if (opened.where !== where) setOpened({ where, count });
  const { moved, settledPress } = usePressGuard();
  const place = useRef<HTMLDivElement>(null);
  function close(closed: Kept) {
    // The button that was pressed goes.
    place.current?.focus({ preventScroll: true });
    setOutcomes((now) => ({ ...now, kept: now.kept.filter((one) => one !== closed) }));
  }
  return (
    <SignedInOnly why="Sign in to open the desk.">
      {(accountId, check) => {
        const own = kept.filter((one) => one.accountId === accountId), here = own.filter((one) => sameItem(one.on.item, item));
        return (
          <div ref={place} tabIndex={-1} className="focus-ring" onClickCapture={settledPress}>
            <Unsaved news={newsOf(own, item, shut)} moved={moved} onClose={close} />
            {item ? (
              <CaseView
                key={`${accountId} ${item.kind} ${item.id}`} item={item} from={state} accountId={accountId} check={check} heard={heard} onShut={setShut}
                least={Math.max(0, ...here.map((one) => (one.refused === null ? one.on.seen.decisions + 1 : 0)))}
                // Whoever sees the case sees how it is. An answer that came after it was asked for may be newer.
                onShown={() => setOutcomes((now) => ({ ...now, kept: now.kept.filter((one) => one.refused === null || one.count >= opened.count || !here.includes(one)) }))}
                onOutcome={(outcome, late) => setOutcomes((now) => ({
                  heard: now.heard + (late ? 1 : 0), count: now.count + 1, kept: [...now.kept, { ...outcome, count: now.count, accountId }],
                }))}
              />
            ) : <Cases key={accountId} state={state} accountId={accountId} check={`${check} ${heard}`} onShut={setShut} />}
          </div>
        );
      }}
    </SignedInOnly>
  );
}

/** Decisions that were not saved, or may not have been, and whose case was left. Each stays until its case is on the page or the person closes it. */
function Unsaved({ news, moved, onClose }: { news: ReturnType<typeof newsOf<Kept>>; moved: () => void; onClose: (one: Kept) => void }) {
  const said = news.map(({ words }) => words).join(" ");
  useLayoutEffect(() => { moved(); }, [moved, said]);
  return (
    <div className="mb-md grid gap-sm empty:hidden">
      {news.map(({ one, words, link }) => (
        <div key={one.count} role="alert" className={`${styles.problem} text-control`}>
          <p className="font-semibold wrap-anywhere">{words}</p>
          <div className="mt-xs flex flex-wrap items-center gap-md">
            {link ? <Link href={caseUrl(one.on.item, "open")} className="inline-flex min-h-11 items-center font-semibold underline focus-ring">Open the case</Link> : null}
            <PressButton onClick={() => onClose(one)}>Close</PressButton>
          </div>
        </div>
      ))}
    </div>
  );
}

function Cases({ state, accountId, check, onShut }: { state: DeskState; accountId: string; /** Another value when the list may be out of date. */ check: string; onShut: (shut: boolean) => void }) {
  const list = useSafetyPages({ view: "desk", state }, accountId, check);
  useShut(list, onShut);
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
