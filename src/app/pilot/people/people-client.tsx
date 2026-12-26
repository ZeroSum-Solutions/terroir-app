"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import { HeldScreen } from "../setup/held-screen";
import { FindPeople } from "./find-people";
import { FollowLists } from "./follow-lists";
import { NotJoinedCard, SignedOutCard } from "./standing-cards";
import { STILL_UNKNOWN } from "./use-command";
import { useFocusTrail } from "./use-focus-trail";
import { ENDED, SaidLine, useMe, whileUnknown } from "./use-me";

const ME = "/pilot/people/me";

/** Finding people, and the reader's own lists. The lists always open. Finding people needs a current age answer. */
export function PeopleClient() {
  const page = useMe();
  const { state, said } = page;
  /** Something that was sent has no clear reply yet. */
  const [unknown, setUnknown] = useState(false);
  // Whoever is here has no lists, so it was not theirs, or went with their profile. Nobody knows whose account is turned off.
  if (unknown && (state.kind === "turned-off" || (state.kind === "signed-in" && state.me.state === "not_joined"))) setUnknown(false);
  function someoneElse(message: string, still: boolean) {
    if (!still) setUnknown(false);
    page.someoneElse(still ? `${message} ${STILL_UNKNOWN}` : message);
  }
  const trail = useFocusTrail();
  // One part around every state of the page, so the focus has somewhere to go when a whole state goes.
  const around = (content: ReactNode) => <div tabIndex={-1} {...trail} className="grid gap-lg outline-none">{content}</div>;
  if (state.kind === "visitor") return around(
    <>
      <SaidLine said={unknown ? ENDED : said} />
      <SignedOutCard page="/pilot/people">Sign in to find people, and to see who follows you.</SignedOutCard>
    </>,
  );
  if (state.kind !== "signed-in") return around(whileUnknown(page));
  const { me } = state;
  return around(
    <>
      <SaidLine said={said} />
      <HeldScreen held={page.held} onRetry={page.checkAgain}>
        {me.state === "not_joined" ? <NotJoinedCard>Join with this account to find people and follow them.</NotJoinedCard> : (
          <div key={me.profile.memberId} className="grid gap-xl">
            {me.ageConfirmed ? <FindPeople me={me} /> : (
              <section className="grid justify-items-start gap-sm text-control">
                <h2 className="font-serif text-subheading">Find someone</h2>
                <p>Confirm your age first. Then you can look people up.</p>
                <Link href={ME} onClick={guarded(ME)} className={SECONDARY_LINK}>Confirm it on Your profile</Link>
              </section>
            )}
            <FollowLists me={me} onSomeoneElse={someoneElse} onUnknown={setUnknown} />
            <Link href={ME} onClick={guarded(ME)} className={`${SECONDARY_LINK} justify-self-start`}>Your profile</Link>
          </div>
        )}
      </HeldScreen>
    </>,
  );
}
