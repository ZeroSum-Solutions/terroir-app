"use client";

import { useRef, useState } from "react";

import type { Decision, DecisionAction, Reason, SafetyRead } from "@/domains/pilot/safety/port";

import type { Refused } from "../safety-api";
import { useSafetyCommand } from "../use-safety-command";

type Case = SafetyRead<"case">;
export type Days = 1 | 7 | 30 | null;
/** `on` is the version of the case that the choice was made on. */
type Draft = { action: DecisionAction | null; on: string | null; rule: Reason | ""; days: Days | undefined; note: string };
const NO_DRAFT: Draft = { action: null, on: null, rule: "", days: undefined, note: "" };

/** Answers that say this person may not have the case open any more. */
const CLOSES: readonly string[] = ["SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED", "SAFETY_NOT_MODERATOR", "SAFETY_SUSPENDED", "SAFETY_NOT_FOUND"];
/** Answers after which the case is not what the page shows. */
const CHANGED: readonly (string | null)[] = ["SAFETY_CASE_CHANGED", "SAFETY_ACTION_UNAVAILABLE"];
const LOOK_FIRST = "We never got an answer about your last decision. If it was saved, it is under “Decisions so far” now. Look there before you decide again.";
const ONE_BEFORE = "We never got an answer about the one before it, so that one may have been saved. Read the case again to see.";

const versionOf = ({ seen }: Case) => JSON.stringify(seen);

/**
 * What a moderator is deciding about one case: what they typed, the decision on its way, and whether an earlier one is still
 * in doubt. It outlasts the case on the page, which can be taken down and read again at any moment. A choice holds only for
 * the version of the case it was made on, so one press never decides about something that nobody has looked at.
 */
export function useDecision({ found, accountId, onClosed, onSaved }: {
  /** The case as it is on the page, or null while there is none to decide on. */ found: Case | null; accountId: string;
  /** This person may not have the case open any more. */ onClosed: (refused: Refused) => void;
  /** `made`: how many decisions the case has with this one. */ onSaved: (action: DecisionAction, made: number) => void;
}) {
  const [draft, setDraft] = useState(NO_DRAFT);
  /** The first version that was on the page since the last decision that was saved. */
  const [opened, setOpened] = useState<string | null>(null);
  /** How many decisions the case had when one was sent that never got an answer. */
  const [doubt, setDoubt] = useState<number | null>(null);
  const sentOn = useRef(0);
  const { send, busy, reset, ...answer } = useSafetyCommand(accountId, (refused) => {
    if (refused.code === "unknown") setDoubt(sentOn.current);
    if (CLOSES.includes(refused.code)) onClosed(refused);
  });
  // What closed the case is said in its place, and is old news if the case comes back.
  const { problem, code } = answer.code !== null && CLOSES.includes(answer.code) ? { problem: null, code: null } : answer;
  const version = found && versionOf(found);
  if (opened === null && version !== null) setOpened(version);

  async function decide(on: Case, reports: number, decision: Decision, note: string) {
    if (busy) return;
    const { decisions } = on.seen;
    sentOn.current = decisions;
    if (!await send({ kind: "decide", item: on.item, decision, note, seen: { ...on.seen, reports } })) return;
    setDoubt(null);
    setDraft(NO_DRAFT);
    setOpened(null);
    onSaved(decision.action, decisions + 1);
  }

  function words(): string | null {
    if (doubt === null) return problem;
    const later = found !== null && doubt !== found.seen.decisions;
    // The same can still be sent again, under its key.
    if (code === "unknown" && !later) return problem;
    // "Nothing was saved" would be about this try, and be read as if it were about both.
    const latest = code === null || code === "unknown" ? "" : CHANGED.includes(code) ? "This one was not saved, because the case has changed." : problem;
    return [latest, later ? LOOK_FIRST : latest && ONE_BEFORE].filter(Boolean).join(" ") || null;
  }

  return {
    draft: { ...draft, action: draft.on === version ? draft.action : null },
    change: ({ action, ...part }: Partial<Omit<Draft, "on">>) => setDraft((before) => ({ ...before, ...part, ...(action === undefined ? {} : { action, on: version }) })),
    decide, busy, problem: words(),
    /** The case is not the one that this person began with. */ moved: opened !== null && version !== null && opened !== version,
    /** Reading the case again would help. */ outdated: CHANGED.includes(code) || doubt !== null,
    /** Before the case is read again. An answer that never came may still be asked for with the same key. */ settle: () => { if (code !== "unknown") reset(); },
  };
}
export type Deciding = ReturnType<typeof useDecision>;
