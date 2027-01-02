"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import { confirmAccount, sessionCount } from "@/lib/pilot/page-account";
import { RefusedLine } from "../people/form-parts";
import { focusIsFree } from "../people/use-focus-trail";
import { SaidLine } from "../people/use-me";
import { when } from "../safety/safety-words";
import { useSettledPress } from "../safety/settled-press";
import { SignedInOnly } from "../safety/signed-in-only";
import { mayPass } from "../setup/held-screen";
import { CARD, type Refused } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { REVIEW_MERGES, REVIEW_PAGES } from "./find-address";
import { haveOneTitle, MergeSheet, type Decided, type Pair } from "./merge-sheet";
import { PageFacts, titleOf } from "./page-facts";
import { readMerges, wineAddress } from "./wines-api";

/** For moderators: the pairs of pages that members say are one wine. The server decides who may read it, and leaves out what this moderator has a part in. */
export function ReviewMerges() {
  return (
    <>
      <h1 className="font-serif">Two pages, one wine?</h1>
      <p className="mt-md mb-lg text-control">For moderators. Members say that these pages are about the same wine. Open both, and compare the producer, the style and the place. One producer can sell a red and a white under one name. You don’t see a pair that you suggested, or one with a page that you added.</p>
      <SignedInOnly why="Sign in to compare pages.">
        {(accountId, check) => <Pairs key={accountId} accountId={accountId} check={check} />}
      </SignedInOnly>
      <Link href={REVIEW_PAGES} onClick={guarded(REVIEW_PAGES)} className="mt-md inline-flex min-h-11 items-center text-control font-medium underline underline-offset-2 focus-ring">Check what a page says</Link>
    </>
  );
}

/** The pairs that wait, part by part. `check` grows each time the server has named who is here. While there is no list, that asks for it again. */
function usePairs(check: number) {
  const [read, setRead] = useState<{ check: number; pairs: Pair[]; next: string | null } | null>(null);
  const [place, setPlace] = useState<{ cursor: string | null; again: number }>({ cursor: null, again: 0 });
  const [failed, setFailed] = useState<{ stamp: string; refused: Refused } | null>(null);
  const { again } = place, cursor = read === null ? null : place.cursor, asOf = read?.check ?? check, stamp = `${asOf} ${again}`;
  const refused = failed?.stamp === stamp ? failed.refused : null;
  useEffect(() => {
    const controller = new AbortController(), started = sessionCount();
    void readMerges(cursor, controller.signal).then((sent) => {
      // An answer for another session, or for someone else, is never shown.
      if (controller.signal.aborted || started !== sessionCount()) return;
      if (sent.ok && sent.data.accountId !== null && !confirmAccount(sent.data.accountId)) return;
      if (sent.ok) {
        const { merges, next } = sent.data.body;
        setFailed(null);
        setRead((before) => ({ check: asOf, pairs: [...(cursor === null ? [] : before?.pairs ?? []), ...merges], next }));
        return;
      }
      setFailed({ stamp, refused: sent });
      // A refusal is about this person, or about a place in the list that has gone. So the next read starts at the top.
      if (!mayPass(sent)) { setRead(null); setPlace({ cursor: null, again }); }
    });
    return () => controller.abort();
  }, [cursor, again, asOf, stamp]);
  /** The same part again, or the list from its top. */
  const retry = () => setPlace({ cursor, again: again + 1 });
  useRetryOnReconnect(refused !== null && mayPass(refused), retry);
  return {
    read, refused, retry,
    restart: () => { setRead(null); setPlace({ cursor: null, again: again + 1 }); },
    more: () => setPlace({ cursor: read?.next ?? null, again: again + 1 }),
    isGoingOn: read !== null && refused === null && cursor !== null && cursor === read.next,
    /** Leaves out a pair that was answered, and after a merge every other pair with the page that went: those have ended. */
    drop: ({ mergeId, goes }: Pair, merged: boolean) => setRead((before) => before && {
      ...before, pairs: before.pairs.filter((pair) => pair.mergeId !== mergeId && !(merged && [pair.goes.wineId, pair.stays.wineId].includes(goes.wineId))),
    }),
  };
}

type Said = Parameters<typeof SaidLine>[0]["said"];
function wordsFor(pair: Pair, decided: Decided): Said {
  const { goes, stays } = pair, sameTitle = haveOneTitle(pair), both = sameTitle ? `The two pages of ${titleOf(goes)}` : `${titleOf(goes)} and ${titleOf(stays)}`;
  const say = (tone: "ok" | "risk", text: string): Said => ({ tone, text, takesFocus: true, fresh: true });
  if (decided === "merged") return say("ok", sameTitle ? `Done. These two pages of ${titleOf(goes)} are one now.` : `Done. ${titleOf(goes)} is part of ${titleOf(stays)} now.`);
  if (decided === "kept") return say("ok", `${both} both stay.`);
  if (decided === "gone") return say("ok", `${both} left the list.`);
  return say("risk", `${both}: we don’t know if your answer was saved. If this pair is still in the list, also behind “Show more”, nobody has answered it yet.`);
}

function Pairs({ accountId, check }: { accountId: string; check: number }) {
  const { read, refused, retry, restart, more, isGoingOn, drop } = usePairs(check);
  const [asked, setAsked] = useState<Pair | null>(null);
  const [said, setSaid] = useState<Said>(null);
  const opener = useRef<HTMLElement | null>(null), list = useRef<HTMLUListElement>(null);
  /** The first of the pairs that "Show more" is to bring. */
  const awaited = useRef<number | null>(null);
  const pairs = read?.pairs, count = pairs?.length ?? 0;
  const settledPress = useSettledPress(pairs?.map(({ mergeId }) => mergeId).join());
  useEffect(() => {
    if (awaited.current === null || count <= awaited.current) return;
    if (focusIsFree() || document.activeElement?.matches("[data-more]")) list.current?.querySelectorAll<HTMLElement>(":scope > li")[awaited.current]?.focus();
    awaited.current = null;
  }, [count]);

  function close(decided: Decided | null) {
    const pair = asked!;
    setAsked(null);
    if (decided === null) return;
    setSaid(wordsFor(pair, decided));
    if (decided === "unsure") restart(); else drop(pair, decided === "merged");
  }
  return (
    <div className="grid justify-items-start gap-md" onClickCapture={settledPress}>
      <SaidLine said={said} />
      {pairs ? count === 0 && read.next === null ? <p className="text-control">No pair waits for you.</p> : (
        <ul ref={list} aria-label="Pairs of pages" className="grid w-full gap-lg empty:hidden">
          {pairs.map((pair) => (
            <li key={pair.mergeId} tabIndex={-1} className={`${CARD} grid gap-md text-control focus-ring`}>
              <p className="text-ink-soft">Suggested {when(pair.suggestedAt)}</p>
              <div className="grid gap-md sm:grid-cols-2">
                <Side says="This page would go" page={pair.goes} />
                <Side says="This page would stay" page={pair.stays} />
              </div>
              <div>
                <PressButton aria-label={`Decide: ${titleOf(pair.goes)}, and ${titleOf(pair.stays)}`} onClick={({ currentTarget }) => { opener.current = currentTarget; setSaid(null); setAsked(pair); }}>Decide</PressButton>
              </div>
            </li>
          ))}
        </ul>
      ) : refused ? null : <p role="status" className="text-control text-ink-soft">Looking for pairs…</p>}
      {refused ? (
        <>
          <RefusedLine refused={refused} page={REVIEW_MERGES} />
          {mayPass(refused) ? <PressButton onClick={retry}>Try again</PressButton> : null}
        </>
      ) : read?.next ? <PressButton data-more busy={isGoingOn} onClick={() => { awaited.current = count; more(); }}>Show more</PressButton> : null}
      {asked ? <MergeSheet key={asked.mergeId} pair={asked} accountId={accountId} check={check} opener={opener} onClose={close} /> : null}
    </div>
  );
}

function Side({ says, page }: { says: string; page: Pair["goes"] }) {
  const href = wineAddress({ wineId: page.wineId, editionId: null });
  return (
    <div className="min-w-0">
      <p className="text-ledger font-semibold">{says}</p>
      <PageFacts page={page} />
      <Link href={href} onClick={guarded(href)} aria-label={`Open the page: ${titleOf(page)}. ${says}.`} className="inline-flex min-h-11 items-center font-semibold underline focus-ring">Open the page</Link>
    </div>
  );
}
