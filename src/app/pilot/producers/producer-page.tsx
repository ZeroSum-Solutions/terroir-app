"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { WrittenText } from "@/components/terroir-ui/written-text";
import { mayAct, type ProducerRead } from "@/domains/pilot/producers/port";
import { REASONS } from "@/domains/pilot/safety/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";
import { confirmAccount } from "@/lib/pilot/page-account";
import { FollowButton } from "../feed/follow-button";
import { PagePosts } from "../feed/page-posts";
import { Photo } from "../media/photo";
import { RISK_NOTICE } from "../people/form-parts";
import { focusIsFree } from "../safety/free-focus";
import { ReportButton } from "../safety/report-button";
import pilot from "../service/pilot-flow.module.css";
import { confirmedAt, failedAt, heldBy, HeldScreen, type Confirmed } from "../setup/held-screen";
import { CARD, useSessionRevision } from "../setup/setup-api";
import { useSheetsAside } from "../setup/use-sheets-aside";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { PanelBoundary } from "../shell/panel-boundary";
import { MISSING, OwnProblem } from "./own-problem";
import { ProducerList } from "./producer-list";
import { placeWords, TeamBadge, writeHref } from "./producer-words";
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
  /** The session in which somebody opened the form for a post, so they may have typed there, and how often they dropped that. */
  const [typedIn, setTypedIn] = useState<number | null>(null), [cleared, setCleared] = useState(0);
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
  const isCurrent = shown.session === changes, reader = isCurrent && me && shown.accountId ? { me, accountId: shown.accountId } : null;
  const hidden = me?.hiddenFor ?? null, veiled = held !== null && justHidden;
  const head = (
    <header>
      <h1 ref={title} tabIndex={-1} className="font-serif outline-none wrap-anywhere">{page.name}</h1>
      <p className="mt-sm flex flex-wrap items-center gap-sm text-control text-ink-soft">{placeWords(page)}{page.claimed ? <TeamBadge /> : null}</p>
    </header>
  );
  const words = (
    <>
      {page.about === null ? null : <WrittenText text={page.about} className="max-w-prose text-body whitespace-pre-line wrap-anywhere" />}
      {page.photos.length === 0 ? null : (
        <ul aria-label="Photos" className="grid gap-md sm:grid-cols-2">{page.photos.map((photo) => <li key={photo.mediaId}><Photo photo={photo} /></li>)}</ul>
      )}
      <p className="text-control text-ink-soft">
        {page.claimed ? "A moderator accepted the team behind this page. This is a test: nobody has checked their papers." : "Nobody from this producer runs this page now."}
      </p>
    </>
  );
  const posts = (
    <div className="contents" onFocusCapture={(event) => { if (event.target.closest("dialog")) setTypedIn(changes); }}>
      <PanelBoundary name="Posts" subject={`${id} ${shown.accountId}`}>
        <PagePosts pageId={id} name={page.name} mayWrite={reader !== null && hidden === null && mayAct(reader.me.role, "announce")} accountId={shown.accountId} cleared={cleared} onChanged={refresh} />
      </PanelBoundary>
    </div>
  );
  return (
    <article onFocusCapture={keepFocus}>
      <div ref={content} tabIndex={-1} className="grid gap-lg outline-none">
        {hidden ? null : veiled ? <Heading title={title} /> : head}
        {hidden || held ? null : problem}
        {hidden || veiled ? null : words}
        {shown.accountId === null ? posts : (
          // What is typed for a post stops its writer from leaving, also while nobody sees it.
          <HeldScreen held={held} onRetry={refresh} onClear={typedIn === changes ? () => setCleared((count) => count + 1) : undefined}>
            <div className="grid gap-lg">
              {/* All of a hidden page is for its team alone, so it is in here. */}
              {hidden ? (
                <>
                  {head}
                  {problem}
                  <p className={RISK_NOTICE}>A moderator hid this page. The reason: {REASONS[hidden]}. Only its team sees it until it is restored.</p>
                  {words}
                </>
              ) : null}
              {/* Not on a hidden page: nobody else can follow it now, and who does goes on. It is a quiet button, because a team has a red one here. */}
              {reader && !hidden ? <FollowButton key={`follow ${reader.accountId}`} target={{ kind: "producer_page", id }} state={reader.me.iFollow} accountId={reader.accountId} onChanged={refresh} /> : null}
              {reader ? <ReaderPart key={reader.accountId} page={page} me={reader.me} accountId={reader.accountId} cleared={cleared} onChanged={refresh} /> : null}
              {/* A hidden page can’t be reported again. Mounted anew, it drops its note. What was on its way arrives without a word about it, and sent again it changes nothing. */}
              {reader && !hidden ? (
                <div className="flex flex-wrap items-center gap-xs">
                  {/* Somebody has to read it, and nobody writes to their own team. */}
                  {page.claimed && reader.me.role === null ? <Link href={writeHref(id)} onClick={guarded(writeHref(id))} className={SECONDARY_LINK}>Write to the team</Link> : null}
                  <ReportButton key={cleared} item={{ kind: "producer_page", id }} accountId={reader.accountId} />
                </div>
              ) : null}
              {/* They stay where they are when a moderator hides the page, because there may be words in them that nobody has sent yet. */}
              {isCurrent ? posts : null}
            </div>
          </HeldScreen>
        )}
        {/* What is for everyone can't be read any more. The team's own page says why. */}
        {hidden || justHidden ? null : <Wines id={id} />}
      </div>
    </article>
  );
}

function Wines({ id }: { id: string }) {
  const { rows, ...list } = useProducerList<"wines">({ view: "wines", id });
  const title = useRef<HTMLHeadingElement>(null);
  const keepFocus = useFocusHome(() => title.current);
  return (
    <section aria-labelledby="producer-wines" onFocusCapture={keepFocus} className={CARD}>
      <h2 id="producer-wines" ref={title} tabIndex={-1} className="font-serif text-subheading outline-none">Wines</h2>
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
