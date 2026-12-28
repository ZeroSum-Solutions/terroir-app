"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { ProducerRead } from "@/domains/pilot/producers/port";
import { REASONS } from "@/domains/pilot/safety/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";
import { confirmAccount } from "@/lib/pilot/page-account";
import { useSignedInAccount } from "../account/use-signed-in-account";
import { FollowButton } from "../feed/follow-button";
import { Photo } from "../media/photo";
import { RISK_NOTICE } from "../people/form-parts";
import { focusIsFree } from "../safety/free-focus";
import { ReportButton } from "../safety/report-button";
import pilot from "../service/pilot-flow.module.css";
import { CARD, useSessionRevision } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { MISSING, OwnProblem } from "./own-problem";
import { ProducerList } from "./producer-list";
import { placeWords, TeamBadge } from "./producer-words";
import { ReaderPart } from "./reader-part";
import { readProducers, type Refused } from "./producers-api";
import { useFocusHome } from "./use-focus-home";
import { useProducerList } from "./use-producer-list";

const BACK: [string, string] = ["/pilot/producers", "All producers"];
type Shown = { answer: ProducerRead<"page">; accountId: string | null; /** The session change it was read in. */ session: number };

/** One producer, for everyone. What the reader is to the page shows only while they are the one it was read for. */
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
  /** The newest answer, while a sheet is open. It could take the sheet away with what was typed on it, or with what became of that. */
  const [held, setHeld] = useState<Shown | Refused | null>(null);
  const newest = useRef<Shown | Refused | null>(null);
  const [again, setAgain] = useState(0);
  const refresh = useCallback(() => setAgain((value) => value + 1), []);
  const take = useCallback((next: Shown | Refused) => {
    const gone = "code" in next;
    newest.current = null;
    setHeld(null);
    setShown(gone ? null : next);
    setRefused(gone ? next : null);
  }, []);
  const article = useRef<HTMLElement>(null);
  const openSheet = useCallback(() => article.current?.querySelector<HTMLDialogElement>("dialog[open]"), []);

  useEffect(() => {
    const stop = new AbortController();
    void readProducers({ view: "page", id }, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      if (sent.ok) {
        // Someone else than before starts every part of the page over, this one too.
        if (sent.accountId !== null && !confirmAccount(sent.accountId)) return;
      } else if (askForAge(sent.code, router)) return;
      // No answer keeps the page that is there. A refusal ends it.
      else if (sent.code === "unknown") return setRefused(sent);
      const next = sent.ok ? { answer: sent.value, accountId: sent.accountId, session: changes } : sent;
      // An answer for a visitor doesn't wait: what is typed is for nobody else.
      if (!openSheet() || (sent.ok && sent.accountId === null)) return take(next);
      newest.current = next;
      setHeld(next);
    }, () => undefined);
    return () => stop.abort();
  }, [id, checks, changes, again, router, take, openSheet]);
  useEffect(() => {
    if (held === null) return;
    const sheet = openSheet();
    const closed = () => {
      // One that is still sending opens again when the browser closes it. And a newer answer may have taken the sheet away.
      if (sheet?.open || newest.current !== held) return;
      take(held);
      // It may be old by now.
      refresh();
    };
    if (!sheet) return closed();
    sheet.addEventListener("close", closed);
    return () => sheet.removeEventListener("close", closed);
  }, [held, take, openSheet, refresh]);
  useRetryOnReconnect(refused?.code === "unknown", refresh);

  // The link or the button that led here is gone, so the person goes on at the name of the page.
  const title = useRef<HTMLHeadingElement>(null);
  const opened = shown !== null;
  useEffect(() => { if (opened && focusIsFree(null)) title.current?.focus({ preventScroll: true }); }, [opened]);
  const keepFocus = useFocusHome(() => title.current);

  const problem = refused ? <OwnProblem refused={refused} onRetry={refresh} back={BACK} /> : null;
  // Somebody else may be here now, and a hidden page is for its team alone.
  if (shown === null || (shown.session !== changes && shown.answer.me?.hiddenFor)) {
    return (
      <>
        <Heading title={title} />
        {problem ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}
      </>
    );
  }
  const { page, me } = shown.answer;
  const reader = shown.session === changes ? { me, accountId: shown.accountId } : { me: null, accountId: null };
  return (
    <article ref={article} onFocusCapture={keepFocus} className="grid gap-lg">
      {held ? <EndsWithSignIn sheet={openSheet} /> : null}
      <header>
        <h1 ref={title} tabIndex={-1} className="font-serif outline-none wrap-anywhere">{page.name}</h1>
        <p className="mt-sm flex flex-wrap items-center gap-sm text-control text-ink-soft">{placeWords(page)}{page.claimed ? <TeamBadge /> : null}</p>
      </header>
      {problem}
      {reader.me?.hiddenFor ? (
        <p className={RISK_NOTICE}>A moderator hid this page. The reason: {REASONS[reader.me.hiddenFor]}. Only its team sees it until it is restored.</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-xs empty:hidden">
        {/* A page that is hidden already can be neither followed nor reported. Nobody is kept from ending a follow. */}
        {reader.me && (reader.me.hiddenFor === null || reader.me.iFollow === "yes")
          ? <FollowButton target={{ kind: "producer_page", id }} state={reader.me.iFollow} accountId={reader.accountId} onChanged={refresh} /> : null}
        {reader.me?.hiddenFor ? null : <ReportButton item={{ kind: "producer_page", id }} accountId={reader.me ? reader.accountId : null} />}
      </div>
      {page.about === null ? null : <p className="max-w-prose text-body whitespace-pre-line wrap-anywhere">{page.about}</p>}
      {page.photos.length === 0 ? null : (
        <ul aria-label="Photos" className="grid gap-md sm:grid-cols-2">{page.photos.map((photo) => <li key={photo.mediaId}><Photo photo={photo} /></li>)}</ul>
      )}
      <p className="text-control text-ink-soft">
        {page.claimed ? "A moderator accepted the team behind this page. This is a test: nobody has checked their papers." : "Nobody from this producer runs this page now."}
      </p>
      {reader.me && reader.accountId ? <ReaderPart key={reader.accountId} page={page} me={reader.me} accountId={reader.accountId} onChanged={refresh} /> : null}
      {/* While the page is hidden, what is for everyone can't be read, and the team's own page says why. */}
      {me?.hiddenFor ? null : <Wines id={id} />}
    </article>
  );
}

/** Closes a sheet that an answer waits for once the sign-in has ended. A refusal doesn't say whom it is for. */
function EndsWithSignIn({ sheet }: { sheet: () => HTMLDialogElement | null | undefined }) {
  const { state } = useSignedInAccount();
  const ended = state.kind === "signed-out";
  useEffect(() => { if (ended) sheet()?.close(); }, [ended, sheet]);
  return null;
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
