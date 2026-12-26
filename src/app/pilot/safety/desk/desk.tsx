"use client";

import { useLayoutEffect } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { reportedItemSchema } from "@/domains/pilot/safety/port";

import { SafetyList } from "../safety-list";
import { mayPass } from "../safety-api";
import styles from "../safety.module.css";
import { Moved, usePressGuard, useSettledPress } from "../settled-press";
import { NotRead, SignedInOnly } from "../signed-in-only";
import { useSafetyPages } from "../use-safety-pages";
import { CaseView } from "./case-view";
import { caseTitle, caseUrl, deskUrl, reasonsWords, reportsWords, STATE, type DeskState } from "./desk-words";

const VIEWS = {
  open: { label: "Open", title: "Open cases", empty: "Nothing waits for you.", older: "Show later cases" },
  decided: { label: "Decided", title: "Decided cases", empty: "There are no decided cases here.", older: "Show earlier cases" },
} as const;

/** The list of cases, or the one case that the address names. The server decides who may read either. */
export function Desk() {
  const params = useSearchParams();
  const item = reportedItemSchema.safeParse({ kind: params.get("kind"), id: params.get("id") }).data;
  const state = params.get("state") === "decided" ? "decided" : "open";
  return (
    <SignedInOnly why="Sign in to open the desk.">
      {(accountId, check) => (item
        ? <CaseView key={`${accountId} ${item.kind} ${item.id}`} item={item} from={state} accountId={accountId} check={check} />
        : <Cases key={accountId} state={state} accountId={accountId} check={check} />)}
    </SignedInOnly>
  );
}

function Cases({ state, accountId, check }: { state: DeskState; accountId: string; check: number }) {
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
