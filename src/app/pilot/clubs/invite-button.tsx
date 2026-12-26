"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { ClubsResult } from "@/domains/pilot/clubs/port";

import { Moved } from "../safety/settled-press";
import { ClubsProblem } from "./clubs-reader";
import { CommandButton } from "./command-button";
import { useMayGoOn } from "./last-press";
import { useClubsCommand } from "./use-clubs-command";

/** What came of an invite, by where the person stands now. */
function wordsFor(result: ClubsResult): string {
  const isNew = result.outcome === "done";
  if (!("place" in result) || result.place === "invited") return isNew ? "Invited. They say yes or no themselves." : "They’re already invited, and haven’t answered yet.";
  return isNew ? "They had asked to join, so they’re in now." : "They’re already in this club.";
}

/** Invites one person to one club. What came of it takes the place of the button. */
export function InviteButton({ clubId, memberId, accountId, since, label, onPress, onDone }: {
  clubId: string; memberId: string; accountId: string; /** Another value once what came of an invite may be untrue. */ since?: string; /** Whom or where to, for somebody who hears the button alone. */ label: string; onPress?: () => void; /** Something may have changed: they were invited, or it was refused. */ onDone?: () => void;
}) {
  const sender = useClubsCommand(accountId, { reread: onDone });
  const [said, setSaid] = useState(""), [seen, setSeen] = useState(since);
  if (seen !== since) {
    setSeen(since);
    setSaid("");
    sender.forget("all");
  }
  const line = useRef<HTMLParagraphElement>(null), moved = useContext(Moved), mayGoOn = useMayGoOn();
  useLayoutEffect(() => { moved(); }, [moved, said, sender.problem]);
  useEffect(() => { if (said && mayGoOn(line.current)) line.current?.focus({ preventScroll: true }); }, [said, mayGoOn]);
  return (
    <>
      <p ref={line} role="status" tabIndex={-1} className="font-medium focus-ring empty:hidden">{said}</p>
      {said ? null : (
        <CommandButton size="sm" sender={{ ...sender, send: (command) => { onPress?.(); return sender.send(command); } }} command={{ kind: "admit_person", clubId, memberId, from: "none" }} working="Inviting…" aria-label={`Invite ${label}`} onDone={(result) => { setSaid(wordsFor(result)); onDone?.(); }}>
          Invite
        </CommandButton>
      )}
      {sender.problem ? <div className="basis-full"><ClubsProblem problem={sender.problem} /></div> : null}
    </>
  );
}
