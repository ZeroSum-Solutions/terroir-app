"use client";

import { useEffect, useRef } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { ClubsCommand, ClubsRead, ClubsResult } from "@/domains/pilot/clubs/port";

import type { Refused } from "../clubs-api";
import { ClubsProblem } from "../clubs-reader";
import { CommandButton } from "../command-button";
import type { ClubsSender } from "../use-clubs-command";
import { PersonName } from "./person-name";

export type PersonOnList = ClubsRead<"people">["rows"][number];
/** What is said on the list to somebody who gave the role up. */
export const STOPPED = "You don’t run the club any more.";
/** One thing an organiser can do about a person. */
type Step = { press: string; command: ClubsCommand; /** What it means, for what is asked about first. */ about?: string; tone?: "danger"; /** What came of it. Another organiser may have been first. */ done: string | ((result: ClubsResult) => string) };

/** Everything that this row allows, in the words of its list. Without `about` it is done at the first press. */
function stepsFor({ person, place, offered, can }: PersonOnList, clubId: string, isMe: boolean): Step[] {
  if (person.state === "former") return [];
  const { memberId } = person, isNamed = person.state === "member", name = isNamed ? `\u2068${person.displayName}\u2069` : "They", are = isNamed ? "is" : "are";
  const admitted = (result: ClubsResult) => ("place" in result && result.place === "invited" ? `${name} can say yes or no to the invite now.`
    : result.outcome === "done" ? `${name} joined the club.` : `${name} ${are} already in this club.`);
  const role = (to: "organiser" | "member") => ({ kind: "set_role", clubId, memberId, role: to }) as const;
  return can.map((action): Step => {
    if (action === "admit") {
      return { press: place === "asked" ? "Let in" : "Invite again", command: { kind: "admit_person", clubId, memberId, from: place === "asked" ? "asked" : "none" }, done: admitted };
    }
    if (action === "make_organiser") {
      return { press: "Ask to run it too", command: role("organiser"), about: "If they say yes, they can do what you can. As long as you run the club too, they can’t put you out or close it.",
        done: (result) => ("place" in result && result.place === "organiser" ? `${name} already ${isNamed ? "runs" : "run"} this club.` : `${name} can say yes or no now.`) };
    }
    if (action === "make_member") {
      if (isMe) return { press: "Stop running it", command: role("member"), about: "You stay a member. Whoever runs the club then can put you out or close it, and only they can give you the role again.", done: STOPPED };
      // They may have said yes to the offer a moment ago, so the words afterwards hold for both.
      return { ...(offered ? { press: "Take the offer back", about: "They were asked to run the club too, and haven’t answered yet." } : { press: "Take the role back", about: "They stay a member, but don’t run the club any more." }),
        command: role("member"), done: `${name} ${isNamed ? "is a member and doesn’t" : "are a member and don’t"} run the club.` };
    }
    const from = place as Exclude<typeof place, "none">, command = { kind: "remove_person", clubId, memberId, from } as const;
    if (place === "invited") return { press: "Take the invite back", command, done: "You took the invite back." };
    if (place === "asked") return { press: "Turn down", command, about: "They can’t ask again, unless an organiser invites them. We don’t tell them.", done: `You turned ${isNamed ? name : "them"} down.` };
    return { press: "Put out", command, tone: "danger", about: "They can’t come back, unless an organiser invites them. We don’t tell them.", done: `${name} ${are} out of the club.` };
  });
}

/** One person on a list, with what the reader can do about them. What can't be undone at once stands behind a first press. */
export function PersonRow({ row, clubId, isMe, sender, problem, isOpen, onOpen, onDone }: {
  row: PersonOnList; clubId: string; isMe: boolean; sender: ClubsSender; /** Why the last press on this row did nothing. */ problem: Refused | null;
  isOpen: boolean; onOpen: (open: boolean) => void; onDone: (words: string) => void;
}) {
  const steps = stepsFor(row, clubId, isMe), now = steps.filter(({ about }) => about === undefined), later = steps.filter(({ about }) => about !== undefined);
  const opener = useRef<HTMLButtonElement>(null), group = useRef<HTMLDivElement>(null), cancelled = useRef(false);
  const { person, place, offered } = row, name = person.state === "member" ? person.displayName : "somebody whose name is hidden";
  // What it held may be gone since it was opened, because the club was read again.
  const isAsking = isOpen && later.length > 0;
  useEffect(() => { if (isOpen && !isAsking) onOpen(false); }, [isOpen, isAsking, onOpen]);
  useEffect(() => {
    if (isAsking) group.current?.focus();
    else if (cancelled.current) opener.current?.focus();
    cancelled.current = false;
  }, [isAsking]);
  const first = later.length === 1 && place === "asked" ? later[0].press : "Change";
  const act = ({ press, command, tone, done }: Step) => (
    <CommandButton key={press} size="sm" tone={tone} sender={sender} command={command} aria-label={`${press}: ${name}`} onDone={(result) => onDone(typeof done === "string" ? done : done(result))}>{press}</CommandButton>
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-sm gap-y-xs">
        <div className="min-w-0 flex-1 basis-40">
          <PersonName person={person} />
          {place === "organiser" ? <p className="text-ink-soft">{isMe ? "You run this club" : "Runs this club"}</p> : offered ? <p className="text-ink-soft">Asked to run it too</p> : isMe ? <p className="text-ink-soft">You</p> : null}
        </div>
        {isAsking ? null : (
          <div className="flex flex-wrap gap-xs">
            {now.map(act)}
            {later.length > 0 ? <PressButton ref={opener} size="sm" disabled={sender.busy !== null} aria-label={`${first}: ${name}`} onClick={() => { sender.forget(); onOpen(true); }}>{first}</PressButton> : null}
          </div>
        )}
      </div>
      {isAsking ? (
        <div ref={group} tabIndex={-1} role="group" aria-label={name} className="mt-sm grid justify-items-start gap-sm rounded-card border border-rule p-md focus-ring">
          {later.map((step) => <div key={step.press} className="grid justify-items-start gap-xs"><p>{step.about}</p>{act(step)}</div>)}
          <PressButton size="sm" disabled={sender.busy !== null} onClick={() => { sender.forget(); cancelled.current = true; onOpen(false); }}>Cancel</PressButton>
        </div>
      ) : null}
      {problem ? <div className="mt-sm"><ClubsProblem problem={problem} /></div> : null}
    </>
  );
}
