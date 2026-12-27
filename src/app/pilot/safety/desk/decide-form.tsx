"use client";

import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { REASONS, type Decision, type DecisionAction, type Reason, type SafetyRead } from "@/domains/pilot/safety/port";

import { CARD, INPUT } from "../../setup/setup-api";
import { tidyNote } from "../safety-api";
import { FieldProblem, SheetProblem } from "../safety-sheet";
import styles from "../safety.module.css";
import { useJustChanged, useSettledPress } from "../settled-press";
import { ACTION_LABELS, effectOf, tellsWords } from "./desk-words";
import type { Days, Deciding } from "./use-decision";

const LENGTHS: readonly { days: Days; label: string }[] = [
  { days: 1, label: "1 day" }, { days: 7, label: "7 days" }, { days: 30, label: "30 days" }, { days: null, label: "Until a moderator ends it" },
];
type Missing = "action" | "rule" | "days" | "note";
const NEEDS_RULE: readonly DecisionAction[] = ["hide", "warn", "suspend"];
/** On a choice, Enter would send the decision. What was typed for another choice may still be there to go with it. */
const enterSendsNothing = (event: KeyboardEvent) => { if (event.key === "Enter") event.preventDefault(); };
/** A key that is held down may have begun on something else. */
const enterSendsOnce = (event: KeyboardEvent) => { if (event.key === "Enter" && event.repeat) event.preventDefault(); };

/** One decision on a case. It is sent with what the page showed: it closes no report that was not on it, and the server refuses it after another decision. */
export function DecideForm({ found, deciding, shown, changed, check, onAgain }: {
  found: SafetyRead<"case">; deciding: Deciding; /** How many reports are on the page. */ shown: { all: number; open: number };
  /** The server has another case now than the page shows. */ changed: boolean; /** Grows when the page comes back. */ check: number; /** Reads the case again. */ onAgain: () => void;
}) {
  const id = useId();
  const { busy, problem, moved, outdated } = deciding;
  const { rule, days, note } = deciding.draft;
  const [missing, setMissing] = useState<{ field: Missing; tries: number } | null>(null);
  const form = useRef<HTMLFormElement>(null);

  const justBack = useJustChanged(check);
  // Nothing on the page would be dismissed while every open report is further down.
  const actions = found.actions.filter((one) => one !== "dismiss" || shown.open > 0);
  // What was open to this case may have gone when it was read again.
  const action = deciding.draft.action !== null && actions.includes(deciding.draft.action) ? deciding.draft.action : null;
  const gone = deciding.chosen !== null && !actions.includes(deciding.chosen) ? deciding.chosen : null;
  const needsRule = action !== null && NEEDS_RULE.includes(action);
  const why = tidyNote(note);
  const decision = action === null ? null : { action, ...(needsRule ? { rule } : {}), ...(action === "suspend" ? { days } : {}) } as Decision;
  /** Nothing new is decided about what nobody has looked at. Only the very one that never got an answer can be sent again. */
  const unseen = changed && (decision === null || why === null || !deciding.unanswered(shown.all, decision, why));
  // Each of these can bring another choice under the finger.
  const settledPress = useSettledPress(`${action} ${missing?.field} ${missing?.tries} ${problem} ${changed}`);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || unseen || justBack()) return;
    const lacks: Missing | null = action === null ? "action" : needsRule && rule === "" ? "rule" : action === "suspend" && days === undefined ? "days" : why === null ? "note" : null;
    setMissing(lacks === null ? null : { field: lacks, tries: (missing?.tries ?? 0) + 1 });
    if (lacks !== null) form.current?.querySelector<HTMLElement>(`[data-field="${lacks}"]`)?.focus();
    if (lacks !== null || decision === null || why === null) return;
    await deciding.decide(found, shown.all, decision, why);
  }
  const change = (part: Parameters<Deciding["change"]>[0]) => { deciding.change(part); setMissing(null); };

  const problemOf = (field: Missing, words: string) => (missing?.field === field ? <FieldProblem key={missing.tries} id={`${id}-${field}`}>{words}</FieldProblem> : null);
  const describes = (field: Missing) => (missing?.field === field ? `${id}-${field}` : undefined);

  const again = changed || outdated ? <PressButton disabled={busy} onClick={onAgain}>Read the case again</PressButton> : null;
  const trouble = problem ? <SheetProblem key={problem} check={check}>{problem}</SheetProblem> : null;
  const news = <p role="status" className="font-semibold empty:hidden">{changed ? "This case has changed since you opened it, and the page does not show how. Read it again before you decide." : ""}</p>;

  if (actions.length === 0) {
    return (
      <section aria-labelledby={`${id}-title`} className={CARD}>
        <h2 id={`${id}-title`} className="font-serif text-subheading">Decide</h2>
        <p className="mt-xs text-control">{found.openReports > 0 ? "Show the later reports first, to decide about them." : "There is nothing left to decide."}</p>
        <div className="mt-sm grid justify-items-start gap-sm text-control empty:hidden">{trouble}{news}{again}</div>
      </section>
    );
  }
  return (
    <section aria-labelledby={`${id}-title`} className={CARD} onClickCapture={settledPress}>
      <h2 id={`${id}-title`} className="font-serif text-subheading">Decide</h2>
      <p role="status" className="mt-xs text-control font-semibold empty:hidden">
        {changed || !moved ? "" : `This case has changed since you first opened it${gone ? `, and “${ACTION_LABELS[gone]}” can’t be chosen any more` : ""}. See what is new above, then choose what should happen.`}
      </p>
      {tellsWords(found, { actions, shown: shown.open, later: found.openReports - shown.open }).map((words) => <p key={words} className="mt-xs text-control text-ink-soft">{words}</p>)}
      <form ref={form} noValidate onSubmit={submit} className={`${styles.form} mt-sm text-control`}>
        <fieldset disabled={busy} className={styles.reasons} aria-describedby={describes("action")}>
          <legend className={styles.label}>What should happen?</legend>
          {problemOf("action", "Choose what should happen first.")}
          {actions.map((key, index) => (
            <div key={key} className="border-b border-rule pb-sm">
              <label className="flex min-h-11 items-center gap-sm font-medium">
                <input
                  type="radio" name={`${id}-action`} data-field={index === 0 ? "action" : undefined} checked={action === key} className="size-5 shrink-0" onKeyDown={enterSendsNothing}
                  aria-describedby={`${id}-${key}-effect`} onChange={() => change({ action: key })}
                />
                {ACTION_LABELS[key]}
              </label>
              <p id={`${id}-${key}-effect`} className="text-ink-soft">{effectOf(key, found)}</p>
            </div>
          ))}
        </fieldset>
        {needsRule ? (
          <div>
            <label htmlFor={`${id}-rule-choice`} className={styles.label}>Which rule was broken?</label>
            {problemOf("rule", "Choose the rule first.")}
            <select
              id={`${id}-rule-choice`} data-field="rule" value={rule} disabled={busy} className={INPUT} aria-invalid={missing?.field === "rule" || undefined}
              aria-describedby={describes("rule")} onChange={(event) => change({ rule: event.target.value as Reason | "" })}
            >
              <option value="">Choose one</option>
              {Object.entries(REASONS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </div>
        ) : null}
        {action === "suspend" ? (
          <fieldset disabled={busy} className={styles.reasons} aria-describedby={describes("days")}>
            <legend className={styles.label}>For how long?</legend>
            {problemOf("days", "Choose how long first.")}
            {LENGTHS.map(({ days: length, label }, index) => (
              <label key={label} className={styles.reason}>
                <input type="radio" name={`${id}-days`} data-field={index === 0 ? "days" : undefined} checked={days === length} onKeyDown={enterSendsNothing} onChange={() => change({ days: length })} />
                {label}
              </label>
            ))}
          </fieldset>
        ) : null}
        <div>
          <label htmlFor={`${id}-why`} className={styles.label}>Why? Only moderators read this.</label>
          {problemOf("note", "Say why first.")}
          <textarea
            id={`${id}-why`} data-field="note" value={note} maxLength={1000} rows={3} disabled={busy} className={`${styles.note} focus-ring`}
            aria-invalid={missing?.field === "note" || undefined} aria-describedby={describes("note")} onChange={(event) => change({ note: event.target.value })}
          />
        </div>
        {trouble}
        {news}
        <div className={styles.actions}>
          {again}
          <PressButton type="submit" tone={action === "hide" || action === "suspend" ? "danger" : "primary"} busy={busy} disabled={busy || unseen} onKeyDown={enterSendsOnce}>
            {busy ? "Saving…" : action === null ? "Save the decision" : ACTION_LABELS[action]}
          </PressButton>
        </div>
      </form>
    </section>
  );
}
