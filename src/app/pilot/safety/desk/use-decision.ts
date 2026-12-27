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
  /** An earlier one never got an answer. */ doubted: boolean;
};
let order = 0;
const NO_DRAFT: Draft = { action: null, on: null, rule: "", days: undefined, note: "" };

/** Answers that say this person may not have the case open any more. */
export const CLOSES: readonly string[] = ["SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED", "SAFETY_NOT_MODERATOR", "SAFETY_SUSPENDED", "SAFETY_NOT_FOUND"];
/** Tells which of these answers a read got, or null when what was asked for is on the page. While neither is known, the last word holds. */
export function useClosed({ value, problem }: Pick<SafetyPages<unknown, unknown>, "value" | "problem">, onRead: (code: string | null) => void) {
  const code = value === null && problem && CLOSES.includes(problem.code) ? problem.code : null, known = value !== null || code !== null;
  const tell = useRef(onRead);
  useLayoutEffect(() => { tell.current = onRead; });
  useLayoutEffect(() => { if (known) tell.current(code); }, [known, code]);
}
/** Answers after which the case is not what the page shows. */
const CHANGED: readonly (string | null)[] = ["SAFETY_CASE_CHANGED", "SAFETY_ACTION_UNAVAILABLE"];
const NO_ANSWER = "We never got an answer about a decision you made here";
const LOOK_FIRST = `${NO_ANSWER}. If it was saved, it is under “Decisions so far” now.`;
const ONE_BEFORE = "We never got an answer about an earlier one, so that one may have been saved. Read the case again to see.";
export const NEITHER = "We never got an answer about an earlier one either, so that one may have been saved instead.";
const NOT_YET = `${NO_ANSWER}. It was not saved when this case was last read.`;
const wordsOf = (decision: Decision, note: string, reports: number) => JSON.stringify([decision, note, reports]);

/**
 * What a moderator is deciding about one case: what they typed, the decision on its way, and whether an earlier one is still
 * in doubt. It outlasts the case on the page, which can be taken down and read again at any moment. A choice holds only for
 * the version of the case it was made on, so one press never decides about something that nobody has looked at.
 */
export function useDecision({ found, list, accountId, held, onSend, onSaved, onOutcome }: {
  /** The case as it is on the page, or null while there is none to decide on. */ found: Case | null; accountId: string; /** Nobody sees the page now. */ held: boolean;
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
  const sent = useRef<(Pick<Outcome, "on" | "decision" | "order"> & { note: string; /** How many the page showed. */ reports: number }) | null>(null);
  /** The last one that was not saved, or may not have been, for as long as the page says so. */
  const unsaved = useRef<Outcome | null>(null);
  const left = useRef(false);
  const tell = useRef(onOutcome);
  useEffect(() => { tell.current = onOutcome; });
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      // An answer can come after the press on a link and before the next page is there, so nobody may have read it.
      if (unsaved.current) tell.current(unsaved.current, false);
    };
  }, []);

  const { send, busy, ...answer } = useSafetyCommand(accountId, (refused) => {
    if (sent.current === null) return;
    const mine = sent.current, made = mine.on.seen.decisions, words = wordsOf(mine.decision, mine.note, mine.reports);
    const before = doubt?.made === made ? doubt.of : [];
    sent.current = null;
    // The same one sent again is one decision, unless the server has said that the last try was not saved.
    unsaved.current = { ...mine, refused, doubted: before.some((one) => refused.code !== "unknown" || one !== words) };
    if (left.current) return tell.current(unsaved.current, true);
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
    sent.current = { on: { item: on.item, about: on.about, seen: on.seen }, decision, note, reports, order: (order += 1) };
    unsaved.current = null;
    // The case shows by now what became of the one that never got an answer.
    if (doubt?.made !== on.seen.decisions) setDoubt(null);
    onSend();
    if (!await send({ kind: "decide", item: on.item, decision, note, seen: { ...on.seen, reports } })) return;
    tell.current({ ...sent.current, refused: null, doubted: false }, left.current);
    sent.current = null;
    if (left.current) return;
    setDoubt(null);
    setDraft(NO_DRAFT);
    setOpened(null);
    onSaved(decision.action, on.seen.decisions + 1);
  }

  const later = found !== null && doubt !== null && doubt.made !== found.seen.decisions;
  const seenSince = later || (doubt === null && readSince);
  useLayoutEffect(() => { if (seenSince && !held && document.visibilityState === "visible") unsaved.current = null; }, [seenSince, found, held]);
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
    /** This very decision was sent before and never got an answer. Sent again it goes under its own key, so it is made once at most. */
    unanswered: (reports: number, decision: Decision, note: string) => doubt !== null && !later && doubt.of.includes(wordsOf(decision, note, reports)),
    /** The case is not the one that this person began with. */ moved: opened !== null && version !== null && opened !== version,
    /** Reading the case again would help. */ outdated: CHANGED.includes(code) || (doubt !== null && !later),
  };
}
export type Deciding = ReturnType<typeof useDecision>;
