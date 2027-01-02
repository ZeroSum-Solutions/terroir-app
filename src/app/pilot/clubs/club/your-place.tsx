"use client";

import Link from "next/link";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { isIn, type ClubPlace, type ClubsRead } from "@/domains/pilot/clubs/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { signInTo } from "../../people/people-api";
import { CARD, PRIMARY_LINK } from "../../setup/setup-api";
import { ClubActions } from "../club-actions";
import { ClubsProblem } from "../clubs-reader";
import { chats, clubHref, PLACE_WORDS, roomHref } from "../clubs-words";
import { CommandButton } from "../command-button";
import type { ClubsSender } from "../use-clubs-command";

type Club = ClubsRead<"club">;
type Props = {
  club: Club; /** Who is signed in, joined or not, and null for a visitor. */ accountId: string | null; sender: ClubsSender; /** What a notice above it says. */ above: string | undefined; /** Reads the club again. */ onAsk: () => void;
  /** Where the last command put the person, while the club hasn't been read since. */ now: ClubPlace | null;
  /** Something was done: what to say about it, and where the person stands now. */ onDone: (words: string, place: ClubPlace) => void;
};
const LABEL = "Your place in this club", JOIN = "/pilot/people/join";

/** Where the reader stands in this club, and what they can do about it. The page around it holds back the second half of a double tap. */
export function YourPlace(props: Props) {
  const { clubId, me } = props.club;
  if (me) return <Mine {...props} me={me} />;
  // The answer is the same for somebody who hasn't joined and for an account that is turned off. The page behind the link tells them apart.
  return props.accountId !== null ? (
    <section className={CARD}>
      <p className="text-control">You need an active Terroir profile to join this club.</p>
      <Link href={JOIN} onClick={guarded(JOIN)} className={`mt-md ${PRIMARY_LINK}`}>Set up or check your profile</Link>
    </section>
  ) : (
    <section className={CARD}>
      <p className="text-control">Sign in to join this club.</p>
      {/* Plain link: /login is a document-only entrance. */}
      <a href={signInTo(clubHref(clubId))} className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
    </section>
  );
}

function Mine({ club: { clubId, access, closed }, me: { memberId, place, can }, sender, now, above, onDone, onAsk }: Omit<Props, "accountId"> & { me: NonNullable<Club["me"]> }) {
  // What the old read offers may be gone, so only what the answer said stands here until the next one.
  if (now !== null) return <section tabIndex={-1} className={`${CARD} text-control focus-ring`} aria-label={LABEL}><p className="font-semibold">{now === "none" ? "You’re not in this club" : PLACE_WORDS[now]}</p></section>;

  const join = { kind: "join_club", clubId } as const, role = (to: "organiser" | "member") => ({ kind: "set_role", clubId, memberId, role: to }) as const;
  // The club may ask for a yes since this page was read, or not any more. The answer says which it was.
  const joined = (result: object) => ("place" in result && result.place === "asked" ? onDone("You asked to join. We’ll tell you when an organiser lets you in.", "asked") : onDone("You’re in.", "member"));
  const enter = can.includes("join") ? <CommandButton tone="primary" sender={sender} command={join} working="Joining…" onDone={joined}>{place === "invited" ? "Accept the invite" : "Join this club"}</CommandButton>
    : can.includes("ask") ? <CommandButton tone="primary" sender={sender} command={join} working="Asking…" onDone={joined}>Ask to join</CommandButton> : null;
  const room = roomHref(clubId), people = clubHref(clubId, "people"), edit = clubHref(clubId, "edit");

  return (
    <section tabIndex={-1} className={`${CARD} grid gap-md text-control focus-ring`} aria-label={LABEL}>
      {place === "none" ? null : <p className="font-semibold">{PLACE_WORDS[place]}</p>}
      {place === "none" && can.length === 0 ? <p>You can’t join this club.</p> : null}
      {can.includes("take_role") ? <p>An organiser asks you to run this club with them. {access === "private" ? "Everyone who is in it or invited can see who runs it." : "Every member of Terroir can see who runs a club."}</p> : null}
      {can.includes("ask") ? <p>An organiser says yes or no.</p> : null}
      {place === "organiser" && !can.includes("leave") ? <p className="text-ink-soft">You’re the only organiser. To leave, find somebody to run the club first, or close it.</p> : null}
      {sender.problem ? <ClubsProblem problem={sender.problem} /> : null}
      {place === "none" ? (enter ? <div>{enter}</div> : null) : (
        <ClubActions clubId={clubId} place={place} can={can} closed={closed} access={access} sender={sender} above={above} onDone={onDone} onAsk={onAsk}>
          {enter}
          {isIn(place) && chats.ready ? <Link href={room} onClick={guarded(room)} className={SECONDARY_LINK}>Open the club’s chat</Link> : null}
          {isIn(place) ? <Link href={people} onClick={guarded(people)} className={SECONDARY_LINK}>{place === "organiser" && !closed ? "Members and requests" : "Members"}</Link> : null}
          {can.includes("edit") ? <Link href={edit} onClick={guarded(edit)} className={SECONDARY_LINK}>Change the club</Link> : null}
          {can.includes("take_role") ? <CommandButton tone="primary" sender={sender} command={role("organiser")} onDone={() => onDone("You run this club now.", "organiser")}>Run it too</CommandButton> : null}
          {can.includes("refuse_role") ? <CommandButton sender={sender} command={role("member")} onDone={() => onDone("You said no. You’re still a member.", "member")}>No, thanks</CommandButton> : null}
        </ClubActions>
      )}
    </section>
  );
}
