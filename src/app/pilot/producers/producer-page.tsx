"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { ProducerRead } from "@/domains/pilot/producers/port";
import { REASONS } from "@/domains/pilot/safety/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";
import { confirmAccount } from "@/lib/pilot/page-account";
import { Photo } from "../media/photo";
import { RISK_NOTICE } from "../people/form-parts";
import { focusIsFree } from "../safety/free-focus";
import { ReportButton } from "../safety/report-button";
import pilot from "../service/pilot-flow.module.css";
import { confirmedAt, failedAt, heldBy, HeldScreen, type Confirmed } from "../setup/held-screen";
import { CARD, useSessionRevision } from "../setup/setup-api";
import { useSheetsAside } from "../setup/use-sheets-aside";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { MISSING, OwnProblem } from "./own-problem";
import { ProducerList } from "./producer-list";
import { placeWords, TeamBadge } from "./producer-words";
import { ReaderPart } from "./reader-part";
import { readProducers, type Refused } from "./producers-api";
import { useFocusHome } from "./use-focus-home";
import { useProducerList } from "./use-producer-list";

const BACK: [string, string] = ["/pilot/producers", "All producers"];
type Shown = { answer: ProducerRead<"page">; accountId: string | null; /** The session change it was read in. */ session: number; /** The check that last named this reader, or failed to. */ confirmed: Confirmed };

/**
 * One producer, for everyone. What the reader is to the page shows only while the newest check has named them, and so does all of a
 * page that a moderator hid, which is for its team alone.
 */
export function ProducerPage({ id }: { /** Null when the address names no page. */ id: string | null }) {
  if (id === null) return <><Heading /><OwnProblem refused={MISSING} back={BACK} /></>;
  return <Producer id={id} />;
}
const Heading = ({ title }: { title?: RefObject<HTMLHeadingElement | null> }) => <header className={pilot.pageHead}><h1 ref={title} tabIndex={-1} className="font-serif outline-none">Producer</h1></header>;

function Producer({ id }: { id: string }) {
  const router = useRouter();
  const { checks, changes } = useSessionRevision();
  const [shown, setShown] = useState<Shown | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  /** The newest answer for the same reader, while a sheet is open. It could take the sheet away with what was typed on it, or with what became of that. */
  const [waiting, setWaiting] = useState<Shown | null>(null);
  const newest = useRef<Shown | null>(null);
  const [again, setAgain] = useState(0);
  const refresh = useCallback(() => setAgain((value) => value + 1), []);
  const take = useCallback((next: Shown | Refused) => {
    const gone = "code" in next;
    newest.current = null;
    setWaiting(null);
    setShown(gone ? null : next);
    setRefused(gone ? next : null);
  }, []);
  // Nothing here is about a visitor.
  const held = shown === null || shown.accountId === null ? null : heldBy(shown.confirmed, checks);
  const content = useSheetsAside(held);
  /** Also one that went aside: a sheet is on the page for as long as somebody uses it. */
  const openSheet = useCallback(() => content.current?.querySelector("dialog"), [content]);

  useEffect(() => {
    const stop = new AbortController();
    void readProducers({ view: "page", id }, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      if (sent.ok) {
        // Someone else than before starts every part of the page over, this one too.
        if (sent.accountId !== null && !confirmAccount(sent.accountId)) return;
      } else if (askForAge(sent.code, router)) return;
      // No answer keeps the page that is there, and hides what is about its reader. A refusal ends it.
      else if (sent.code === "unknown") {
        setShown((before) => before && { ...before, confirmed: before.confirmed.checked === checks ? before.confirmed : failedAt(checks, sent.words) });
        return setRefused(sent);
      }
      // It waits for no sheet: this reader may not see the page any more.
      else return take(sent);
      const next = { answer: sent.value, accountId: sent.accountId, session: changes, confirmed: confirmedAt(checks) };
      // Nor does an answer for a visitor: what is typed is for nobody else.
      if (!openSheet() || sent.accountId === null) return take(next);
      newest.current = next;
      setShown((before) => before && { ...before, confirmed: next.confirmed });
      setRefused(null);
      setWaiting(next);
    }, () => undefined);
    return () => stop.abort();
  }, [id, checks, changes, again, router, take, openSheet]);
  useEffect(() => {
    if (waiting === null) return;
    const sheet = openSheet();
    const closed = () => {
      // One that is still sending opens again when the browser closes it. And a newer answer may have taken the sheet away.
      if (sheet?.open || newest.current !== waiting) return;
      take(waiting);
      // It may be old by now.
      refresh();
    };
    if (!sheet) return closed();
    sheet.addEventListener("close", closed);
    return () => sheet.removeEventListener("close", closed);
  }, [waiting, take, openSheet, refresh]);
  useRetryOnReconnect(refused?.code === "unknown", refresh);

  // The link or the button that led here is gone, so the person goes on at the name of the page.
  const title = useRef<HTMLHeadingElement>(null);
  const opened = shown !== null;
  useEffect(() => { if (opened && focusIsFree(null, title.current)) title.current?.focus({ preventScroll: true }); }, [opened]);
  const keepFocus = useFocusHome(() => title.current);

  const problem = refused ? <OwnProblem refused={refused} onRetry={refresh} back={BACK} /> : null;
  /** A moderator hid it while a sheet is open. The page is as it was until the sheet closes, or until nobody can say who is here. */
  const justHidden = Boolean(waiting?.answer.me?.hiddenFor);
  // Somebody else may be here now, and a hidden page is for its team alone.
  if (shown === null || (shown.session !== changes && (shown.answer.me?.hiddenFor || justHidden))) {
    return (
      <>
        <Heading title={title} />
        {problem ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}
      </>
    );
  }
  const { page, me } = shown.answer;
  // After a session change nothing about the reader before it is here any more, not even hidden.
  const reader = shown.session === changes && me && shown.accountId ? { me, accountId: shown.accountId } : null;
  const veiled = held !== null && justHidden;
  const head = (
    <header>
      <h1 ref={title} tabIndex={-1} className="font-serif outline-none wrap-anywhere">{page.name}</h1>
      <p className="mt-sm flex flex-wrap items-center gap-sm text-control text-ink-soft">{placeWords(page)}{page.claimed ? <TeamBadge /> : null}</p>
    </header>
  );
  const words = (
    <>
      {page.about === null ? null : <p className="max-w-prose text-body whitespace-pre-line wrap-anywhere">{page.about}</p>}
      {page.photos.length === 0 ? null : (
        <ul aria-label="Photos" className="grid gap-md sm:grid-cols-2">{page.photos.map((photo) => <li key={photo.mediaId}><Photo photo={photo} /></li>)}</ul>
      )}
      <p className="text-control text-ink-soft">
        {page.claimed ? "A moderator accepted the team behind this page. This is a test: nobody has checked their papers." : "Nobody from this producer runs this page now."}
      </p>
    </>
  );
  const own = reader ? <ReaderPart key={reader.accountId} page={page} me={reader.me} accountId={reader.accountId} onChanged={refresh} /> : null;
  return (
    <article onFocusCapture={keepFocus}>
      <div ref={content} tabIndex={-1} className="grid gap-lg outline-none">
        {me?.hiddenFor ? (
          <HeldScreen key="hidden" held={held} onRetry={refresh}>
            <div className="grid gap-lg">
              {head}
              {problem}
              <p className={RISK_NOTICE}>A moderator hid this page. The reason: {REASONS[me.hiddenFor]}. Only its team sees it until it is restored.</p>
              {words}
              {/* It can’t be reported again, and what is for everyone can't be read. The team's own page says why. */}
              {own}
            </div>
          </HeldScreen>
        ) : (
          <>
            {veiled ? <Heading title={title} /> : head}
            {held ? null : problem}
            {veiled ? null : words}
            {shown.accountId === null ? null : (
              <HeldScreen key="shown" held={held} onRetry={refresh}>
                {reader ? <div className="grid gap-lg">{own}<div className="flex flex-wrap items-center gap-xs"><ReportButton item={{ kind: "producer_page", id }} accountId={reader.accountId} /></div></div> : null}
              </HeldScreen>
            )}
            {/* What is for everyone can't be read any more. */}
            {justHidden ? null : <Wines id={id} />}
          </>
        )}
      </div>
    </article>
  );
}

function Wines({ id }: { id: string }) {
  const { rows, ...list } = useProducerList<"wines">({ view: "wines", id });
  return (
    <section aria-labelledby="producer-wines" className={CARD}>
      <h2 id="producer-wines" className="font-serif text-subheading">Wines</h2>
      <p className="mt-xs mb-md text-control text-ink-soft">Every wine here that names this producer.</p>
      <ProducerList rows={rows} list={list} rowKey={(wine) => wine.wineId} empty={<p className="text-control">No wine names it yet.</p>}>
        {({ wineId, name }) => {
          const href = `/pilot/wines?id=${wineId}`;
          return <Link href={href} onClick={guarded(href)} className="flex min-h-14 items-center px-md py-sm text-body-lg font-semibold wrap-anywhere focus-ring rounded-card hover:bg-surface-raised">{name}</Link>;
        }}
      </ProducerList>
    </section>
  );
}
