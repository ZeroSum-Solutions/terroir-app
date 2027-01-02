"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";

import type { MyMembership } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { NotJoinedCard, SignedOutCard } from "../people/standing-cards";
import { STILL_UNKNOWN } from "../people/use-command";
import { useFocusTrail } from "../people/use-focus-trail";
import { ENDED, SaidLine, useMe, whileUnknown, type Me } from "../people/use-me";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { useSheetsAside } from "../setup/use-sheets-aside";
import type { Told } from "./use-feed-command";

const ME = "/pilot/people/me";
export type Joined = Extract<MyMembership, { state: "joined" }>;
/** What a part of the page needs to know, and how it tells what became of something. */
export type Kit = Told & { me: Joined; done: Me["done"]; unsay: () => void };

/**
 * What both feed pages do about who is here: only a member whose age is known gets the page itself. Anyone else gets `visitor`, which
 * is what is open to everyone beside a card that asks them in. `why` ends "Sign in to". `page` is where to come back to.
 */
export function FeedFrame({ page: address, why, visitor, children }: {
  page: string; why: string;
  /** `accountId` is that of somebody who is signed in and has no profile. They read as a visitor does. */
  visitor: (accountId: string | null, card: ReactNode) => ReactNode;
  children: (kit: Kit) => ReactNode;
}) {
  const page = useMe();
  const { state, said } = page;
  /** Something that was sent has no clear reply yet. */
  const [unknown, setUnknown] = useState(false);
  // Whoever is here has no posts, so it was not theirs, or went with their profile. Nobody knows whose account is turned off.
  if (unknown && (state.kind === "turned-off" || (state.kind === "signed-in" && state.me.state === "not_joined"))) setUnknown(false);
  const onSomeoneElse = (message: string, still: boolean) => {
    if (!still) setUnknown(false);
    page.someoneElse(still ? `${message} ${STILL_UNKNOWN}` : message);
  };
  const content = useSheetsAside(page.held), trail = useFocusTrail();
  // One part around every state of the page, so the focus has somewhere to go when a whole state goes.
  const around = (inside: ReactNode) => <div ref={content} tabIndex={-1} {...trail} className="grid gap-lg outline-none">{inside}</div>;
  if (state.kind === "visitor") return around(
    <>
      <SaidLine said={unknown ? ENDED : said} />
      {visitor(null, <SignedOutCard page={address}>Sign in to {why}</SignedOutCard>)}
    </>,
  );
  if (state.kind !== "signed-in") return around(whileUnknown(page));
  const { me } = state;
  return around(
    <>
      <SaidLine said={said} />
      <HeldScreen held={page.held} onRetry={page.checkAgain}>
        {me.state === "not_joined" ? visitor(me.accountId, <NotJoinedCard>Join with this account to {why}</NotJoinedCard>)
          : !me.ageConfirmed ? <AgeCard />
            : <div key={me.profile.memberId} className="grid gap-xl">{children({ me, done: page.done, unsay: page.unsay, onSomeoneElse, onUnknown: setUnknown })}</div>}
      </HeldScreen>
    </>,
  );
}

function AgeCard() {
  return (
    <section className={CARD}>
      <h2 className="font-serif text-subheading">Confirm your age first</h2>
      <p className="mt-xs text-control text-ink-soft">Then you can read what people share here.</p>
      <Link href={ME} onClick={guarded(ME)} className={`mt-md ${PRIMARY_LINK}`}>Confirm it on Your profile</Link>
    </section>
  );
}
