"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Decision, DecisionAction, Reason, SafetyRead } from "@/domains/pilot/safety/port";

import type { Refused } from "../safety-api";
import { useSafetyCommand } from "../use-safety-command";
import { stateOf, type SafetyPages } from "../use-safety-pages";

type Case = SafetyRead<"case">;
export type Days = 1 | 7 | 30 | null;
/** `on` is the version of the case that the choice was made on. */
type Draft = { action: DecisionAction | null; on: string | null; rule: Reason | ""; days: Days | undefined; note: string };
/** What became of one decision. */
export type Outcome = {
  on: Pick<Case, "item" | "about" | "seen">; decision: Decision; /** Grows with each decision that is sent. */ order: number; /** Null: it was saved. */ refused: Refused | null;
  /** Another one before it never got an answer. */ doubted: boolean; /** This person may not have the case open any more. */ closed: boolean;
};
let order = 0;
const NO_DRAFT: Draft = { action: null, on: null, rule: "", days: undefined, note: "" };

/** Answers that say this person may not have the case open any more. */
const CLOSES: readonly string[] = ["SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED", "SAFETY_NOT_MODERATOR", "SAFETY_SUSPENDED", "SAFETY_NOT_FOUND"];
/** The answer to a read that took down what was on the page, when that is one of these. */
export const closedBy = ({ value, problem }: Pick<SafetyPages<unknown, unknown>, "value" | "problem">) => (value === null && problem && CLOSES.includes(problem.code) ? problem.code : null);
/** Tells whether the desk is closed to this person. While that isn't known, the last word holds. Only for a moderator is a case not found. */
export function useShut(list: Parameters<typeof closedBy>[0], onShut: (shut: boolean) => void) {
  const code = closedBy(list), shut = list.value === null && code === null ? null : code !== null && code !== "SAFETY_NOT_FOUND";
  useLayoutEffect(() => { if (shut !== null) onShut(shut); }, [shut, onShut]);
}
/** Answers after which the case is not what the page shows. */
const CHANGED: readonly (string | null)[] = ["SAFETY_CASE_CHANGED", "SAFETY_ACTION_UNAVAILABLE"];
const NO_ANSWER = "We never got an answer about a decision you made here";
const LOOK_FIRST = `${NO_ANSWER}. If it was saved, it is under “Decisions so far” now.`;
const ONE_BEFORE = "We never got an answer about the one before it, so that one may have been saved. Read the case again to see.";
export const NEITHER = "We never got an answer about the one before it either, so that one may have been saved instead.";
const NOT_YET = `${NO_ANSWER}. It was not saved when this case was last read.`;

/**
 * What a moderator is deciding about one case: what they typed, the decision on its way, and whether an earlier one is still
 * in doubt. It outlasts the case on the page, which can be taken down and read again at any moment. A choice holds only for
 * the version of the case it was made on, so one press never decides about something that nobody has looked at.
 */
export function useDecision({ found, list, accountId, onSend, onSaved, onOutcome }: {
  /** The case as it is on the page, or null while there is none to decide on. */ found: Case | null; accountId: string;
  /** How the case was read. */ list: Pick<SafetyPages<unknown, Case>, "value" | "problem" | "from" | "begun" | "refuse">; onSend: () => void;
  /** `made`: how many decisions the case has with this one. */ onSaved: (action: DecisionAction, made: number) => void;
  /** Of each decision that was saved, and of one that still was not when the case left the page. `late`: the answer came after that. */
  onOutcome: (outcome: Outcome, late: boolean) => void;
}) {
  const [draft, setDraft] = useState(NO_DRAFT);
  /** The first version that was on the page since the last decision that was saved. */
  const [opened, setOpened] = useState<string | null>(null);
  /** The decisions that never got an answer, and how many the case had when they were sent. */
  const [doubt, setDoubt] = useState<{ made: number; of: string[] } | null>(null);
  /** How many reads had begun when the last refusal came. Only a later one shows how the case is after it. */
  const [refusedAt, setRefusedAt] = useState(0);
  /** The decision on its way. */
  const sent = useRef<Pick<Outcome, "on" | "decision" | "order"> | null>(null);
  /** The last one that was not saved, or may not have been, for as long as the page says so. */
  const unsaved = useRef<Outcome | null>(null);
  const left = useRef(false);
  const closed = closedBy(list) !== null;
  const last = useRef({ tell: onOutcome, closed });
  useEffect(() => { last.current = { tell: onOutcome, closed }; });
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      // An answer can come after the press on a link and before the next page is there, so nobody may have read it.
      if (unsaved.current) last.current.tell({ ...unsaved.current, closed: unsaved.current.closed || last.current.closed }, false);
    };
  }, []);

  const { send, busy, ...answer } = useSafetyCommand(accountId, (refused) => {
    if (sent.current === null) return;
    const mine = sent.current, made = mine.on.seen.decisions, words = JSON.stringify(mine.decision);
    const before = doubt?.made === made ? doubt.of : [];
    sent.current = null;
    // The same one sent again is one decision, unless the server has said that the last try was not saved.
    unsaved.current = { ...mine, refused, doubted: before.some((one) => refused.code !== "unknown" || one !== words), closed: CLOSES.includes(refused.code) };
    if (left.current) return last.current.tell(unsaved.current, true);
    if (refused.code === "unknown") setDoubt({ made, of: [...before, words] });
    setRefusedAt(list.begun());
    if (CLOSES.includes(refused.code)) list.refuse(refused);
  });
  const readSince = list.from > refusedAt;
  // The words of an answer that closes the case stand in its place, and are no news about the one that comes after them.
  const { problem, code } = answer.code !== null && (CLOSES.includes(answer.code) || (readSince && answer.code !== "unknown")) ? { problem: null, code: null } : answer;
  const version = found && stateOf(found);
  if (opened === null && version !== null) setOpened(version);

  async function decide(on: Case, reports: number, decision: Decision, note: string) {
    if (busy) return;
    sent.current = { on: { item: on.item, about: on.about, seen: on.seen }, decision, order: (order += 1) };
    unsaved.current = null;
    // The case shows by now what became of the one that never got an answer.
    if (doubt?.made !== on.seen.decisions) setDoubt(null);
    onSend();
    if (!await send({ kind: "decide", item: on.item, decision, note, seen: { ...on.seen, reports } })) return;
    last.current.tell({ ...sent.current, refused: null, doubted: false, closed: false }, left.current);
    sent.current = null;
    if (left.current) return;
    setDoubt(null);
    setDraft(NO_DRAFT);
    setOpened(null);
    onSaved(decision.action, on.seen.decisions + 1);
  }

  const later = found !== null && doubt !== null && doubt.made !== found.seen.decisions;
  const seenSince = later || (doubt === null && readSince);
  useLayoutEffect(() => { if (seenSince) unsaved.current = null; }, [seenSince, found]);
  function words(): string | null {
    if (doubt === null) return problem;
    // The same can still be sent again, under its key.
    if (code === "unknown" && !later) return new Set(doubt.of).size > 1 ? `${problem} ${NEITHER}` : problem;
    // "Nothing was saved" would be about this try, and be read as if it were about both.
    const latest = code === null || code === "unknown" ? "" : CHANGED.includes(code) ? "This one was not saved, because the case has changed." : problem;
    if (later) return [latest, LOOK_FIRST, found.actions.length > 0 ? "Look there before you decide again." : ""].filter(Boolean).join(" ");
    return latest ? `${latest} ${ONE_BEFORE}` : readSince ? NOT_YET : null;
  }

  return {
    draft: { ...draft, action: draft.on === version ? draft.action : null }, /** Also when it was chosen for another version. */ chosen: draft.action,
    change: ({ action, ...part }: Partial<Omit<Draft, "on">>) => setDraft((before) => ({ ...before, ...part, ...(action === undefined ? {} : { action, on: version }) })),
    decide, busy, problem: words(), /** Said where there is no case to show. */ doubted: doubt === null ? null : `${NO_ANSWER}, so it may have been saved.`,
    /** The case is not the one that this person began with. */ moved: opened !== null && version !== null && opened !== version,
    /** Reading the case again would help. */ outdated: CHANGED.includes(code) || (doubt !== null && !later),
  };
}
export type Deciding = ReturnType<typeof useDecision>;
