"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { AskEnding, ENDINGS } from "./ask-ending";
import { when, Who, type FollowAct } from "./follow-words";
import type { FollowView } from "./people-api";
import { PersonName } from "./person-name";
import type { FollowItem } from "./use-follow-list";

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
  const opener = useRef<HTMLButtonElement>(null), wasAsking = useRef(false);
  useEffect(() => {
    if (!asking && wasAsking.current) opener.current?.focus();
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
        <AskEnding ending={ending} label={`${ending.button} ${who}`} who={<Who item={item} />} busy={busy} sending={sending !== null} onYes={() => onAct(ending.act)} onKeep={() => setAsking(false)} />
      ) : null}
    </li>
  );
}
