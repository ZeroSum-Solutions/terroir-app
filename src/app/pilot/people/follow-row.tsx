"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { when, Who, type FollowAct } from "./follow-words";
import type { FollowView } from "./people-api";
import { PersonName } from "./person-name";
import type { FollowItem } from "./use-follow-list";

/** What ends a follow asks once more, in the row, because it can't be taken back from this side alone. */
const ENDINGS = {
  followers: { act: "remove_follower", button: "Remove", ask: (who: ReactNode) => <>{who} stops seeing what you share with your followers. They can follow you or ask again.</>, yes: "Yes, remove", keep: "Keep this follower" },
  following: { act: "unfollow", button: "Unfollow", ask: (who: ReactNode) => <>You stop seeing what {who} shares with followers. To follow again, you may have to wait for a yes.</>, yes: "Yes, unfollow", keep: "Keep following" },
} as const;

/** One person in the reader's own list. A closed profile has no id, so there is nothing left to end. */
export function FollowRow({ view, item, who, busy, sending, onAct }: {
  view: FollowView; item: FollowItem;
  /** What the buttons call this person. No other row of the list has the same. */
  who: string;
  /** Something is being sent about any row of the list. `sending`: what is sent about this one. */
  busy: boolean; sending: FollowAct | null;
  onAct: (act: FollowAct) => void;
}) {
  const [asking, setAsking] = useState(false);
  const group = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null), wasAsking = useRef(false);
  useEffect(() => {
    if (asking) group.current?.focus(); else if (wasAsking.current) opener.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  const { person, since } = item;
  /** A button that is being sent says so in place of its name. */
  const words = (act: FollowAct, name: string, label: string) => sending === act ? { children: "Saving…" } : { children: name, "aria-label": label };
  const ending = view === "requests" ? null : ENDINGS[view];
  return (
    <li tabIndex={-1} className="grid gap-sm border-b border-rule py-md text-control outline-none">
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div className="min-w-0">
          <PersonName person={person} />
          <p className="text-ledger text-ink-soft">{view === "requests" ? "Asked" : "Since"} <time dateTime={since}>{when(since)}</time></p>
        </div>
        {person.state === "former" || asking ? null : !ending ? (
          <div className="flex flex-wrap gap-xs">
            <PressButton size="sm" disabled={busy} onClick={() => onAct("accept")} {...words("accept", "Let them follow", `Let them follow: ${who}`)} />
            <PressButton size="sm" disabled={busy} onClick={() => onAct("refuse")} {...words("refuse", "Say no", `Say no to ${who}`)} />
          </div>
        ) : <PressButton ref={opener} size="sm" disabled={busy} aria-label={`${ending.button} ${who}`} onClick={() => setAsking(true)}>{ending.button}</PressButton>}
      </div>
      {asking && ending ? (
        <div ref={group} tabIndex={-1} role="group" aria-label={`${ending.button} ${who}`} className="grid gap-sm rounded-card border border-risk-ink bg-risk-wash p-md focus-ring">
          <p className="wrap-anywhere">{ending.ask(<Who item={item} />)}</p>
          <div className="flex flex-wrap gap-xs">
            <PressButton size="sm" tone="danger" busy={sending !== null} disabled={busy} onClick={() => onAct(ending.act)}>{sending ? "Saving…" : ending.yes}</PressButton>
            <PressButton size="sm" disabled={busy} onClick={() => setAsking(false)}>{ending.keep}</PressButton>
          </div>
        </div>
      ) : null}
    </li>
  );
}
