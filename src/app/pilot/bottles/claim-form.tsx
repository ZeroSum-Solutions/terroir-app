"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { CLAIM_CONFIDENCES, CLAIM_KINDS, CLAIM_SOURCES, type BottleCommand, type HistoryEntry } from "@/domains/pilot/bottles/port";

import { CARD, INPUT, useLeaveGuardWithWords } from "../setup/setup-api";
import { checkClaim, CLAIM_FIELDS, type ClaimField, type ClaimProblems } from "./claim-check";
import { savedWords, type useBottleCommand } from "./use-bottle-command";

/** Words about what went wrong. */
export const RISK = "rounded-md bg-risk-wash px-sm py-xs text-control text-risk-ink";
/** For when the request whose answer is unknown can't be sent again, because its form is gone. */
export const DOUBT = "We don’t know if that was saved. Look for it in the list before you write it again.";
export const REFUSED = "What you said earlier wasn’t saved.";
/** Why a form keeps the person on the page. */
export const leaveWords = (busy: boolean, unsure: boolean) => (busy ? "This is still being sent. Wait for the answer, then leave."
  : unsure ? "We don’t know yet if this was saved. Send it again or close it before you leave this page." : "Save this or cancel it before you leave this page.");
export type ClaimEntry = Extract<HistoryEntry, { kind: "claim" }>;
const MONTHS = Array.from({ length: 12 }, (_, index) => [String(index + 1).padStart(2, "0"),
  new Intl.DateTimeFormat(undefined, { calendar: "gregory", month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2020, index, 1)))] as const);

/**
 * What the owner knows of a bottle's past: a new line, or other words for one they wrote. The fields keep their own values,
 * so they are read once, when they are sent. What is typed stays in them only: this may be a shared tablet.
 */
export function ClaimForm({ bottleId, entry, now, command: { send, busy, problem }, onSaved, onChanged, onClose }: {
  bottleId: string; /** The line to change, as it was on screen, or null for a new one. */ entry: ClaimEntry | null; /** That line as the list has it now. */ now: ClaimEntry | null;
  /** The page holds it, so a request whose answer is unknown keeps its key when the form is gone. */ command: ReturnType<typeof useBottleCommand>;
  /** With the words that say it. */ onSaved: (words: string, entryId: string) => void; /** The server says that the history isn't as it is on screen. */ onChanged: () => void; onClose: () => void;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [problems, setProblems] = useState<ClaimProblems>({});
  /** Says beside the button that nothing went out: the focus says nothing to somebody who is in the wrong field already. */
  const [isStopped, setStopped] = useState(false);
  const [typed, setTyped] = useState(false);
  /** Whether it was saved isn't known. Until it is, only the same words can be sent, so they are never saved twice. */
  const [sent, setSent] = useState<BottleCommand | null>(null);
  const unsure = problem?.code === "unknown" && sent !== null;
  /** The line that is replaced, or null for a new one. */
  const target = useRef(entry?.entryId ?? null);
  const save = useRef<HTMLButtonElement>(null);
  const held = useLeaveGuardWithWords(typed || busy || unsure, leaveWords(busy, unsure));
  useEffect(() => { title.current?.focus(); }, []);
  // The button is off while it is busy, and that drops the keyboard's place.
  useEffect(() => { if (problem && document.activeElement === document.body) save.current?.focus(); }, [problem]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.current) return;
    if (unsure) return void deliver(sent);
    const checked = checkClaim(new FormData(form.current));
    // Drawn before the focus moves, so the field already names its problem, and drawn anew so it is said each time.
    flushSync(() => { setProblems({}); setStopped(false); });
    if ("problems" in checked) {
      flushSync(() => { setProblems(checked.problems); setStopped(true); });
      const first = CLAIM_FIELDS.find((name) => checked.problems[name]);
      form.current.querySelector<HTMLElement>(`[data-field="${first}"]`)?.focus();
      return;
    }
    const { claim } = checked;
    // After the person was told that it changed, Save replaces the line that the list shows at that moment. Before that, the one that was opened.
    if (problem?.code === "BOTTLES_CLAIM_CHANGED" && now) target.current = now.takenBackAt === null ? now.entryId : null;
    const entryId = target.current;
    await deliver(entryId !== null ? { kind: "correct_claim", bottleId, entryId, claim } : { kind: "add_claim", bottleId, claim });
  }
  async function deliver(command: BottleCommand) {
    setSent(command);
    const receipt = await send(command);
    if (receipt) onSaved(savedWords(receipt, "What you said was saved."), receipt.entryId);
    else onChanged();
  }

  const said = entry?.said ?? null;
  const [year = "", month = "", day = ""] = said?.when?.split("-") ?? [];
  const field = (name: ClaimField) => ({
    name, "data-field": name, disabled: busy || unsure, className: INPUT, "aria-invalid": problems[name] ? true : undefined, "aria-describedby": problems[name] ? `${id}-${name}` : undefined,
  });
  const wrong = (name: ClaimField) => (problems[name] ? <p id={`${id}-${name}`} className={`mt-xs ${RISK}`}>{problems[name]}</p> : null);
  return (
    <form ref={form} noValidate aria-labelledby={`${id}-title`} onSubmit={(event) => void submit(event)} onChange={() => setTyped(true)} className={`${CARD} grid gap-md`}>
      <h3 id={`${id}-title`} ref={title} tabIndex={-1} className="font-serif text-subheading font-bold focus-ring">{entry ? "Change what you said" : "What do you know of its past?"}</h3>
      <p className="text-control text-ink-soft">{entry ? "What you said before stays in the history below it." : "It is kept as your own words, apart from what Terroir recorded."}</p>
      <Labelled label="What happened" problem={wrong("kind")}><Choice {...field("kind")} choices={Object.entries(CLAIM_KINDS)} chosen={said?.kind} /></Labelled>
      <fieldset className="min-w-0">
        <legend className="mb-xs text-control">When, as far as you know</legend>
        <div className="grid gap-sm sm:grid-cols-[1fr_1.5fr_1fr]">
          <Labelled label="Year"><input {...field("when")} name="year" inputMode="numeric" maxLength={4} autoComplete="off" defaultValue={year} /></Labelled>
          <Labelled label="Month"><Choice {...field("when")} name="month" choices={MONTHS} chosen={month} none="Not known" /></Labelled>
          <Labelled label="Day"><Choice {...field("when")} name="day" chosen={day} none="Not known"
            choices={Array.from({ length: 31 }, (_, index) => [String(index + 1).padStart(2, "0"), String(index + 1)] as const)} /></Labelled>
        </div>
        {wrong("when")}
      </fieldset>
      <Labelled label="In your words, if you like. Needed for “Something else”." problem={wrong("words")}><textarea {...field("words")} rows={3} defaultValue={said?.words ?? ""} /></Labelled>
      <Labelled label="How you know" problem={wrong("source")}><Choice {...field("source")} choices={Object.entries(CLAIM_SOURCES)} chosen={said?.source} /></Labelled>
      <Labelled label="How sure you are" problem={wrong("confidence")}><Choice {...field("confidence")} choices={Object.entries(CLAIM_CONFIDENCES)} chosen={said?.confidence} /></Labelled>
      {problem ? <p role="alert" className={RISK}>{problem.code === "unknown" && !unsure ? DOUBT : problem.words}{problem.code === "BOTTLES_CLAIM_CHANGED" && now && now.takenBackAt !== null ? " It was taken back, so Save writes a new line." : ""}</p> : null}
      {isStopped ? <p role="alert" className={RISK}>Nothing was sent. Check the fields marked above.</p> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton ref={save} type="submit" tone="primary" busy={busy}>{unsure ? "Send again" : "Save"}</PressButton>
        <PressButton disabled={busy} onClick={onClose}>{unsure ? "Close" : "Cancel"}</PressButton>
      </div>
    </form>
  );
}

export const Labelled = ({ label, problem, children }: { label: string; problem?: ReactNode; children: ReactNode }) => <div className="min-w-0"><label className="block text-control">{label}{children}</label>{problem}</div>;

export function Choice({ choices, chosen = "", none = "Choose", ...select }: Omit<Parameters<typeof SelectField>[0], "children"> & { choices: readonly (readonly [string, string])[]; chosen?: string; /** The words for no choice, or null when there is always one. */ none?: string | null }) {
  return (
    <SelectField {...select} defaultValue={chosen}>
      {none === null ? null : <option value="">{none}</option>}
      {choices.map(([value, words]) => <option key={value} value={value}>{words}</option>)}
    </SelectField>
  );
}
