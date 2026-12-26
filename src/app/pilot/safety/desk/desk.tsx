"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { reportedItemSchema } from "@/domains/pilot/safety/port";

import { SafetyList } from "../safety-list";
import { when } from "../safety-words";
import { SignedInOnly } from "../signed-in-only";
import { useSafetyPages } from "../use-safety-pages";
import { CaseView } from "./case-view";
import { caseTitle, caseUrl, DESK, reasonsWords, STATE } from "./desk-words";

const VIEWS = {
  open: { href: DESK, label: "Open", title: "Open cases", empty: "Nothing waits for you.", older: "Show later cases" },
  decided: { href: `${DESK}?state=decided`, label: "Decided", title: "Decided cases", empty: "Nothing has been decided yet.", older: "Show earlier cases" },
} as const;

/** The list of cases, or the one case that the address names. The server decides who may read either. */
export function Desk() {
  const params = useSearchParams();
  const item = reportedItemSchema.safeParse({ kind: params.get("kind"), id: params.get("id") }).data;
  const state = params.get("state") === "decided" ? "decided" : "open";
  return (
    <SignedInOnly why="Sign in to open the desk.">
      {(accountId, check) => (item
        ? <CaseView key={`${accountId} ${item.kind} ${item.id}`} item={item} accountId={accountId} check={check} />
        : <Cases key={`${accountId} ${state}`} state={state} accountId={accountId} check={check} />)}
    </SignedInOnly>
  );
}

function Cases({ state, accountId, check }: { state: keyof typeof VIEWS; accountId: string; check: number }) {
  const list = useSafetyPages({ view: "desk", state }, accountId, check);
  const { title, empty, older } = VIEWS[state];
  // Someone who may not open the desk reads why, and no list.
  if (list.rows === null && list.problem && list.problem.code !== "unknown") return <p role="alert" className="text-control">{list.problem.words}</p>;
  return (
    <div className="grid gap-md">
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
            <Link href={caseUrl(row.item)} className="inline-flex min-h-11 items-center font-medium underline wrap-anywhere focus-ring">{caseTitle(row)}</Link>
            <p>{reasonsWords(row.reasons)}</p>
            <p className="text-ink-soft">
              {row.openReports > 0 ? `${row.openReports} open ${row.openReports === 1 ? "report" : "reports"}, the first ${when(row.firstAt)}.` : `Last reported ${when(row.lastAt)}.`}
              {row.itemState === "visible" ? "" : ` ${STATE[row.itemState]}`}
            </p>
          </>
        )}
      </SafetyList>
    </div>
  );
}
