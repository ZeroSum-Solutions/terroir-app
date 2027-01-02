"use client";

import { useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { ProducerRole } from "@/domains/pilot/producers/port";
import { SafetySheet, SheetProblem } from "../safety/safety-sheet";
import { useProducerCommand } from "./use-producer-command";

/** A team that somebody is on. `onlyManager`: it ends when they go, as far as this screen knows. */
export type Leaving = { pageId: string; /** This stay on the team. Who left and joined again has another. */ placeId: string; name: string; role: ProducerRole; onlyManager: boolean };
type Props = {
  opened: Leaving; /** As it is now. Null once this person is not on the team. */ now: Leaving | null; accountId: string;
  /** The team may have changed. */ onStale: () => void; onClose: () => void; onLeft: () => void;
};

/**
 * Leaving a team, which is refused to nobody. The last manager hears first that the team ends. Draw it beside the team and not
 * in it: a read that comes before the answer finds this person gone, and takes the team away.
 */
export function LeaveSheet({ opened, now, accountId, onStale, onClose, onLeft }: Props) {
  const here = now?.placeId === opened.placeId ? now : null;
  const { pageId, placeId, name, role, onlyManager } = here ?? opened;
  const { send, busy, problem } = useProducerCommand(accountId);
  /** The server said that nobody else manages the page. The list here may be older, and a repeat has to ask for the same. */
  const [told, setTold] = useState(false);
  if (problem?.code === "PRODUCER_LAST_MANAGER" && !told) setTold(true);
  const ends = onlyManager || told;
  const close = () => { onClose(); if (problem) onStale(); };
  if (here === null && busy === null) {
    return (
      <SafetySheet title={now ? "You joined this team again" : "You aren’t on this team now"} onClose={close}>
        <p className="wrap-anywhere">{now ? `Your earlier place on the team of ${name} ended meanwhile, and you have a new one. Nothing was done to that.` : `You left the team of ${name}, a manager removed you, or the team ended.`}</p>
        <div><PressButton onClick={close}>Close</PressButton></div>
      </SafetySheet>
    );
  }
  return (
    <SafetySheet title={ends ? "End this team?" : "Leave this team?"} notice={problem?.words ?? null} busy={busy !== null} onClose={close}>
      {ends ? (
        <p className="wrap-anywhere">You are the only manager of {name}. If you leave, the team ends for everybody on it, and nobody runs the page until a moderator accepts a new claim. The next team can’t read what people wrote to this one. To keep the team, make somebody else a manager first.</p>
      ) : <p className="wrap-anywhere">You can’t act for {name} or read what people wrote to it after that, until a manager invites you again.{role === "manager" ? " Invitations that you sent and nobody has answered end too." : ""}</p>}
      <p className="text-control text-ink-soft">What you wrote on the page stays.</p>
      {problem && problem.code !== "PRODUCER_LAST_MANAGER" ? <SheetProblem>{problem.words}</SheetProblem> : null}
      <div className="flex flex-wrap gap-xs">
        <PressButton tone="danger" busy={busy !== null} onClick={async () => { if (await send({ kind: "leave", pageId, placeId, endTeam: ends })) onLeft(); }}>{ends ? "Leave and end the team" : "Leave the team"}</PressButton>
        <PressButton disabled={busy !== null} onClick={close}>Not now</PressButton>
      </div>
    </SafetySheet>
  );
}
