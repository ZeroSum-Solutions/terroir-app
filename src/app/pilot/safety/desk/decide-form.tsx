"use client";

import { useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { REASONS, type Decision, type DecisionAction, type Reason, type SafetyRead } from "@/domains/pilot/safety/port";

import { CARD, INPUT } from "../../setup/setup-api";
import { tidyNote } from "../safety-api";
import { FieldProblem, SheetProblem } from "../safety-sheet";
import styles from "../safety.module.css";
import { useSettledPress } from "../settled-press";
import { useSafetyCommand } from "../use-safety-command";
import { ACTION_LABELS, effectOf, tellsWords } from "./desk-words";

const LENGTHS = [
  { days: 1, label: "1 day" }, { days: 7, label: "7 days" }, { days: 30, label: "30 days" }, { days: null, label: "Until a moderator ends it" },
] as const;
type Days = (typeof LENGTHS)[number]["days"];
type Missing = "action" | "rule" | "days" | "note";
const NEEDS_RULE: readonly DecisionAction[] = ["hide", "warn", "suspend"];
/** Answers that say this person may not have the case open any more. */
const CLOSES: readonly string[] = ["SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED", "SAFETY_NOT_MODERATOR", "SAFETY_NOT_FOUND"];
/** Answers after which the case is not what the page shows. */
const CHANGED: readonly (string | null)[] = ["SAFETY_CASE_CHANGED", "SAFETY_ACTION_UNAVAILABLE"];

/** One decision on a case. It is sent with what the page showed: it closes no report that was not on it, and the server refuses it after another decision. */
export function DecideForm({ found, accountId, shown, onAgain, onClosed, onDecided }: {
  found: SafetyRead<"case">; accountId: string; /** How many reports are on the page. */ shown: { all: number; open: number };
  /** Reads the case again because the moderator asked. */ onAgain: () => void; /** The same after an answer in `CLOSES`. */ onClosed: () => void; onDecided: (words: string) => void;
}) {
  const id = useId();
  const [chosen, setChosen] = useState<DecisionAction | null>(null);
  const [rule, setRule] = useState<Reason | "">("");
  const [days, setDays] = useState<Days | undefined>(undefined);
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState<{ field: Missing; tries: number } | null>(null);
  const [opened] = useState(() => JSON.stringify(found.seen));
  const { send, busy, problem, code, reset } = useSafetyCommand(accountId, (refused) => { if (CLOSES.includes(refused)) onClosed(); });
  const form = useRef<HTMLFormElement>(null);

  // A problem can bring another choice under the finger.
  const settledPress = useSettledPress(missing ? `${missing.field} ${missing.tries}` : problem);

  // Nothing on the page would be dismissed while every open report is further down.
  const actions = found.actions.filter((one) => one !== "dismiss" || shown.open > 0);
  // What was open to this case may have gone when it was read again.
  const action = chosen !== null && actions.includes(chosen) ? chosen : null;
  const needsRule = action !== null && NEEDS_RULE.includes(action);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const words = tidyNote(note);
    const lacks: Missing | null = action === null ? "action" : needsRule && rule === "" ? "rule" : action === "suspend" && days === undefined ? "days" : words === null ? "note" : null;
    setMissing(lacks === null ? null : { field: lacks, tries: (missing?.tries ?? 0) + 1 });
    if (lacks !== null) form.current?.querySelector<HTMLElement>(`[data-field="${lacks}"]`)?.focus();
    if (lacks !== null || action === null || words === null) return;
    const decision = { action, ...(needsRule ? { rule } : {}), ...(action === "suspend" ? { days } : {}) } as Decision;
    if (await send({ kind: "decide", item: found.item, decision, note: words, seen: { ...found.seen, reports: shown.all } })) onDecided(`Saved: ${ACTION_LABELS[action].toLowerCase()}.`);
  }

  const problemOf = (field: Missing, words: string) => (missing?.field === field ? <FieldProblem key={missing.tries} id={`${id}-${field}`}>{words}</FieldProblem> : null);
  const describes = (field: Missing) => (missing?.field === field ? `${id}-${field}` : undefined);

  if (actions.length === 0) {
    return (
      <section aria-labelledby={`${id}-title`} className={CARD}>
        <h2 id={`${id}-title`} className="font-serif text-subheading">Decide</h2>
        <p className="mt-xs text-control">{found.openReports > 0 ? "Show the later reports first, to decide about them." : "There is nothing left to decide."}</p>
      </section>
    );
  }
  return (
    <section aria-labelledby={`${id}-title`} className={CARD} onClickCapture={settledPress}>
      <h2 id={`${id}-title`} className="font-serif text-subheading">Decide</h2>
      {opened !== JSON.stringify(found.seen) ? <p role="status" className="mt-xs text-control font-semibold">This case changed after you opened it. Look at it again before you decide.</p> : null}
      {tellsWords(found, { shown: shown.open, later: found.openReports - shown.open }).map((words) => <p key={words} className="mt-xs text-control text-ink-soft">{words}</p>)}
      <form ref={form} noValidate onSubmit={submit} className={`${styles.form} mt-sm text-control`}>
        <fieldset disabled={busy} className={styles.reasons} aria-describedby={describes("action")}>
          <legend className={styles.label}>What should happen?</legend>
          {problemOf("action", "Choose what should happen first.")}
          {actions.map((key, index) => (
            <div key={key} className="border-b border-rule pb-sm">
              <label className="flex min-h-11 items-center gap-sm font-medium">
                <input
                  type="radio" name={`${id}-action`} data-field={index === 0 ? "action" : undefined} checked={action === key} className="size-5"
                  aria-describedby={`${id}-${key}-effect`} onChange={() => { setChosen(key); setMissing(null); }}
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
              aria-describedby={describes("rule")} onChange={(event) => { setRule(event.target.value as Reason | ""); setMissing(null); }}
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
                <input type="radio" name={`${id}-days`} data-field={index === 0 ? "days" : undefined} checked={days === length} onChange={() => { setDays(length); setMissing(null); }} />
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
            aria-invalid={missing?.field === "note" || undefined} aria-describedby={describes("note")} onChange={(event) => { setNote(event.target.value); setMissing(null); }}
          />
        </div>
        {problem ? <SheetProblem>{problem}</SheetProblem> : null}
        <div className={styles.actions}>
          {CHANGED.includes(code) ? <PressButton disabled={busy} onClick={() => { reset(); onAgain(); }}>Read the case again</PressButton> : null}
          <PressButton type="submit" tone={action === "hide" || action === "suspend" ? "danger" : "primary"} busy={busy} disabled={busy}>
            {busy ? "Saving…" : action === null ? "Save the decision" : ACTION_LABELS[action]}
          </PressButton>
        </div>
      </form>
    </section>
  );
}
