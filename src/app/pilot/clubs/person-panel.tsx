"use client";

import { useEffect, useState, type ComponentType } from "react";

import { CARD, useSessionRevision } from "../setup/setup-api";
import type { PersonPanelProps } from "../shell/person-panels";
import { ClubsProblem } from "./clubs-reader";
import { InviteButton } from "./invite-button";
import { useClubsRead } from "./use-clubs-read";

/** On another person's page: the clubs that the reader runs, to invite this person to one. Which clubs somebody is in shows only inside a club. */
export const PersonPanel: ComponentType<PersonPanelProps> = ({ memberId, isMe, accountId }) => (isMe || accountId === null ? null : <InviteToClub memberId={memberId} accountId={accountId} />);

function InviteToClub({ memberId, accountId }: { memberId: string; accountId: string }) {
  // After a return to the tab what was said of an invite may be untrue, and the clubs may be others.
  const { checks } = useSessionRevision(), { value, problem, busy, read } = useClubsRead({ view: "mine" }, accountId, checks), hasMore = value !== null && value.next !== null && problem === null;
  // Their latest places come first, and a club that they started long ago last.
  useEffect(() => { if (hasMore) void read("more"); }, [hasMore, value, read]);
  const clubs = value?.rows.flatMap(({ club, can }) => (club && can.includes("invite") ? [club] : [])) ?? [];
  // Without an answer nobody knows if they run a club. After a refusal, or while there is nothing to read from, there is none to show.
  const unread = problem?.code === "unknown" ? problem : null;
  const [wasShown, setWasShown] = useState(false), isAgain = wasShown && clubs.length === 0 && !unread && (busy || hasMore), isShown = clubs.length > 0 || unread !== null || isAgain;
  if (isShown !== wasShown) setWasShown(isShown);
  if (!isShown) return null;
  return (
    <section className={CARD}>
      <h2 tabIndex={-1} className="font-serif text-subheading focus-ring">Invite to a club</h2>
      <p role="status" className="mt-sm text-control text-ink-soft empty:hidden">{isAgain ? "Loading…" : ""}</p>
      {unread ? <div className="mt-sm"><ClubsProblem problem={unread} of="your clubs" onRetry={() => void read()} /></div> : null}
      <ul className="mt-sm empty:hidden">
        {clubs.map(({ clubId, name }) => (
          <li key={clubId} className="flex flex-wrap items-center justify-between gap-sm border-t border-rule py-sm text-control first:border-t-0">
            <span className="min-w-0 flex-1 basis-40 font-medium wrap-anywhere"><bdi>{name}</bdi></span>
            <InviteButton clubId={clubId} memberId={memberId} accountId={accountId} since={String(checks)} label={`to ${name}`} />
          </li>
        ))}
      </ul>
    </section>
  );
}
