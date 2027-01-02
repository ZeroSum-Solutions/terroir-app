"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { PressButton } from "@/components/terroir-ui/press-button";
import { memberIdSchema } from "@/domains/pilot/people/port";
import { reportedItemSchema, type ReportedItem } from "@/domains/pilot/safety/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { PersonComments } from "../../feed/person-comments";
import { PersonPosts } from "../../feed/person-posts";
import { claimsHref } from "../../producers/producer-words";
import { REVIEW_MERGES } from "../../wines/find-address";
import { focusIsFree } from "../free-focus";
import { OpensCase } from "../report-button";
import { SafetyList } from "../safety-list";
import { mayPass } from "../safety-api";
import styles from "../safety.module.css";
import { Moved, usePressGuard, useSettledPress } from "../settled-press";
import { NotRead, SignedInOnly } from "../signed-in-only";
import { useSafetyPages } from "../use-safety-pages";
import { CaseView } from "./case-view";
import { DESK_FILTERS } from "./desk-filters";
import { caseTitle, caseUrl, deskUrl, newsOf, reasonsWords, reportsWords, sameItem, STATE, type DeskState } from "./desk-words";
import { CLOSES, useClosed, type Outcome } from "./use-decision";

const VIEWS = {
  open: { label: "Open", title: "Open cases", empty: "Nothing waits for you.", older: "Show later cases" },
  decided: { label: "Decided", title: "Decided cases", empty: "There are no decided cases here.", older: "Show earlier cases" },
} as const;

/** What moderators decide on a page of its own: who works for a producer, and which wine pages are about the same wine. */
const ELSEWHERE = [[claimsHref("waiting", null), "Producer claims"], [REVIEW_MERGES, "Wine pages"]] as const;

type Kept = Outcome & { count: number; accountId: string };
const keyOf = (accountId: string, { kind, id }: ReportedItem) => `${accountId} ${kind} ${id}`;

/** The list of cases, or the one case that the address names. The server decides who may read either. */
export function Desk() {
  const params = useSearchParams();
  const item = reportedItemSchema.safeParse({ kind: params.get("kind"), id: params.get("id") }).data;
  const state = params.get("state") === "decided" ? "decided" : "open";
  const person = memberIdSchema.safeParse(params.get("person")).data;
  /** What became of the decisions made here. `heard` grows with each answer that came late: what is on the page then may be out of date. */
  const [{ heard, count, kept }, setOutcomes] = useState<{ heard: number; count: number; kept: Kept[] }>({ heard: 0, count: 0, kept: [] });
  /** The accounts that the desk is closed to, and the cases that are closed to one, by what the server answered last. */
  const [closed, setClosed] = useState<readonly string[]>([]);
  /** Only a read opens again what was closed: the answer to a decision can be older than the last read. */
  function onRead(code: string | null, accountId: string, item?: ReportedItem) {
    // Only a moderator is told that a case is not there.
    const missing = code === "SAFETY_NOT_FOUND", shut = code !== null && !missing, one = item && !shut ? keyOf(accountId, item) : null;
    setClosed((now) => [...now.filter((key) => key !== accountId && key !== one), ...(shut ? [accountId] : missing && one ? [one] : [])]);
  }
  const where = item ? keyOf("", item) : "";
  /** How many outcomes there were when this case was opened. */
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
      {(accountId, check, held) => {
        const own = kept.filter((one) => one.accountId === accountId), here = own.filter((one) => sameItem(one.on.item, item));
        return (
          <div ref={place} tabIndex={-1} className="focus-ring" onClickCapture={settledPress}>
            <Unsaved news={newsOf(own, item, (one) => closed.includes(accountId) || closed.includes(keyOf(accountId, one)))} moved={moved} onClose={close} />
            {item ? (
              <CaseView
                key={keyOf(accountId, item)} item={item} from={state} accountId={accountId} check={check} held={held} heard={heard} onRead={(code) => onRead(code, accountId, item)}
                least={Math.max(0, ...here.map((one) => (one.refused === null ? one.on.seen.decisions + 1 : 0)))}
                // Whoever sees the case sees how it is. An answer that came after it was asked for may be newer.
                onShown={() => setOutcomes((now) => ({ ...now, kept: now.kept.filter((one) => one.refused === null || one.count >= opened.count || !here.includes(one)) }))}
                onOutcome={(outcome, late) => {
                  const code = outcome.refused?.code;
                  if (code && CLOSES.includes(code)) setClosed((now) => [...now, code === "SAFETY_NOT_FOUND" ? keyOf(accountId, item) : accountId]);
                  setOutcomes((now) => ({ heard: now.heard + (late ? 1 : 0), count: now.count + 1, kept: [...now.kept, { ...outcome, count: now.count, accountId }] }));
                }}
              />
            ) : person ? <PostsBy key={`${accountId} ${person}`} memberId={person} from={state} accountId={accountId} check={`${check} ${heard}`} onRead={(code) => onRead(code, accountId)} />
              : <Cases key={accountId} state={state} accountId={accountId} check={`${check} ${heard}`} onRead={(code) => onRead(code, accountId)} />}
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

/** What the two lists leave out, so that nobody takes them for everything. */
const NOT_HERE = [
  "Posts for followers only, unless you follow this person.",
  "Comments below a post that you can’t open.",
  "Comments below a post by somebody who blocked this person, or whom this person blocked. Nobody can read those now.",
  "Everything, if you blocked this person or they blocked you. Then another moderator has to look.",
  "Reviews.",
];

/**
 * The posts and comments under one person's name that this moderator may see like anyone else. An item that nobody reported has no case. The moderator's own
 * report makes one: whatever stands here opens for them, and they aren't a party to it, unless they look at their own. So the sheet leads on to it.
 * A case about something that readers see without its writer's name has no way here: see "Unsigned items" in the port.
 */
function PostsBy({ memberId, from, accountId, check, onRead }: { memberId: string; from: DeskState; accountId: string; check: string; onRead: Parameters<typeof useClosed>[1] }) {
  // Only to learn who may work here. The posts are for everybody, and what stands around them is not.
  const desk = useSafetyPages({ view: "desk", state: from }, accountId, check);
  useClosed(desk, onRead);
  const { moved, settledPress } = usePressGuard();
  const top = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null), posts = useRef<HTMLDivElement>(null);
  const isOpen = desk.rows !== null;
  useLayoutEffect(() => { moved(); }, [moved, check, isOpen]);
  // Each list loads by itself, and posts that come move the comments down.
  useEffect(() => {
    if (!isOpen || !posts.current) return;
    const grown = new ResizeObserver(() => moved());
    grown.observe(posts.current);
    return () => grown.disconnect();
  }, [moved, isOpen]);
  // The link that led here is gone. The person may have gone on to the one above while this was loading.
  useEffect(() => { if (isOpen && focusIsFree(null, top.current)) heading.current?.focus(); }, [isOpen]);
  return (
    <div className="grid gap-md" onClickCapture={settledPress}>
      <div ref={top} tabIndex={-1} className="focus-ring">
        <Link href={deskUrl(from)} className="inline-flex min-h-11 items-center text-control font-semibold underline focus-ring">All cases</Link>
        {isOpen ? (
          <>
            <h2 ref={heading} tabIndex={-1} className="mt-xs font-serif text-heading-sm focus-ring">Posts and comments by this person</h2>
            <p className="mt-xs text-control text-ink-soft">To hide one, report it first. That opens a case about it, where you can decide.</p>
            <p className="mt-sm text-control text-ink-soft">What is not here:</p>
            <ul className="mt-xs grid list-disc gap-xs pl-md text-control text-ink-soft">{NOT_HERE.map((words) => <li key={words}>{words}</li>)}</ul>
          </>
        ) : null}
      </div>
      {isOpen ? <OpensCase value><div ref={posts}><PersonPosts memberId={memberId} accountId={accountId} isForDesk /></div><PersonComments memberId={memberId} accountId={accountId} /></OpensCase>
        : desk.problem ? <NotRead problem={desk.problem} onRetry={() => void desk.read("all")} />
          : <p role="status" className="text-control text-ink-soft">Loading…</p>}
    </div>
  );
}

function Cases({ state, accountId, check, onRead }: { state: DeskState; accountId: string; /** Another value when the list may be out of date. */ check: string; onRead: Parameters<typeof useClosed>[1] }) {
  const list = useSafetyPages({ view: "desk", state }, accountId, check);
  useClosed(list, onRead);
  const { title, empty, older } = VIEWS[state];
  const { moved, settledPress } = usePressGuard();
  // The page that comes back after a check of the account counts too.
  useLayoutEffect(() => { moved(); }, [moved, check]);
  // These links stand above the list, so nothing that happens in it moves them.
  const settledChoice = useSettledPress(check);
  // Someone who may not open the desk reads why, and no list.
  if (list.rows === null && list.problem && !mayPass(list.problem.code)) return <NotRead problem={list.problem} onRetry={() => void list.read("all")} />;
  return (
    <Moved value={moved}>
      <div className="grid gap-md">
        <div className="flex flex-wrap items-center gap-x-md gap-y-xs" onClickCapture={settledChoice}>
          <nav aria-label="Cases" className="flex gap-xs">
            {(["open", "decided"] as const).map((key) => (
              <Link
                key={key} href={deskUrl(key)} aria-current={key === state ? "page" : undefined}
                className={`${styles.choice} inline-flex min-h-11 items-center rounded-pill border border-rule-strong px-md text-control font-semibold focus-ring aria-[current]:bg-surface-inverse aria-[current]:text-on-inverse`}
              >
                {VIEWS[key].label}
              </Link>
            ))}
          </nav>
          {ELSEWHERE.map(([href, label]) => <Link key={href} href={href} onClick={guarded(href)} className="inline-flex min-h-11 items-center text-control font-semibold underline focus-ring">{label}</Link>)}
        </div>
        <div onClickCapture={settledPress}>
          <SafetyList key={state} title={title} empty={empty} older={older} list={list} filter={DESK_FILTERS[state]}>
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
