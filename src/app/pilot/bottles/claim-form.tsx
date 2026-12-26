"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { CLAIM_CONFIDENCES, CLAIM_KINDS, CLAIM_SOURCES, CLAIM_WORDS_MAX, type HistoryEntry } from "@/domains/pilot/bottles/port";

import { CARD, INPUT, useLeaveGuardWithWords } from "../setup/setup-api";
import { checkClaim, CLAIM_FIELDS, type ClaimField, type ClaimProblems } from "./claim-check";
import { useBottleCommand } from "./use-bottle-command";

export type ClaimEntry = Extract<HistoryEntry, { kind: "claim" }>;
const MONTHS = Array.from({ length: 12 }, (_, index) => [String(index + 1).padStart(2, "0"),
  new Intl.DateTimeFormat(undefined, { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2020, index, 1)))] as const);

/**
 * What the owner knows of a bottle's past: a new line, or other words for one they wrote. The fields keep their own values,
 * so they are read once, when they are sent. What is typed stays in them only: this may be a shared tablet.
 */
export function ClaimForm({ accountId, bottleId, entry, onSaved, onChanged, onClose }: {
  accountId: string; bottleId: string; /** The line to change, as it is on screen, or null for a new one. */ entry: ClaimEntry | null;
  onSaved: (entryId: string) => void; /** The server says that the history isn't as it is on screen. */ onChanged: () => void; onClose: () => void;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [problems, setProblems] = useState<ClaimProblems>({});
  const [typed, setTyped] = useState(false);
  const { send, busy, problem } = useBottleCommand(accountId);
  const held = useLeaveGuardWithWords(typed || busy, "Save this or cancel it before you leave this page.");
  useEffect(() => { title.current?.focus(); }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.current || busy) return;
    const checked = checkClaim(new FormData(form.current));
    setProblems("problems" in checked ? checked.problems : {});
    if ("problems" in checked) {
      const first = CLAIM_FIELDS.find((name) => checked.problems[name]);
      form.current.querySelector<HTMLElement>(`[data-field="${first}"]`)?.focus();
      return;
    }
    const { claim } = checked;
    const receipt = await send(entry ? { kind: "correct_claim", bottleId, entryId: entry.entryId, claim } : { kind: "add_claim", bottleId, claim });
    if (receipt) onSaved(receipt.entryId);
    else onChanged();
  }

  const said = entry?.said ?? null;
  const [year = "", month = "", day = ""] = said?.when?.split("-") ?? [];
  const field = (name: ClaimField) => ({
    name, "data-field": name, disabled: busy, className: INPUT, "aria-invalid": problems[name] ? true : undefined, "aria-describedby": problems[name] ? `${id}-${name}` : undefined,
  });
  const wrong = (name: ClaimField) => (problems[name] ? <p id={`${id}-${name}`} className="mt-xs rounded-md bg-risk-wash px-sm py-xs text-control text-risk-ink">{problems[name]}</p> : null);
  return (
    <form ref={form} noValidate aria-labelledby={`${id}-title`} onSubmit={(event) => void submit(event)} onChange={() => setTyped(true)} className={`${CARD} grid gap-md`}>
      <h3 id={`${id}-title`} ref={title} tabIndex={-1} className="font-serif text-subheading font-bold focus-ring">{entry ? "Change what you said" : "What do you know of its past?"}</h3>
      <p className="text-control text-ink-soft">{entry ? "What you said before stays in the history below it." : "It is kept as your own words, apart from what Terroir recorded."}</p>
      <Labelled label="What happened" problem={wrong("kind")}><Choice {...field("kind")} choices={Object.entries(CLAIM_KINDS)} chosen={said?.kind} /></Labelled>
      <fieldset className="min-w-0">
        <legend className="text-control">When, as far as you know</legend>
        <div className="grid grid-cols-[1fr_1.5fr_1fr] gap-sm">
          <Labelled label="Year"><input {...field("when")} name="year" inputMode="numeric" maxLength={4} autoComplete="off" defaultValue={year} /></Labelled>
          <Labelled label="Month"><Choice {...field("when")} name="month" data-field={undefined} choices={MONTHS} chosen={month} none="Not known" /></Labelled>
          <Labelled label="Day"><Choice {...field("when")} name="day" data-field={undefined} chosen={day} none="Not known"
            choices={Array.from({ length: 31 }, (_, index) => [String(index + 1).padStart(2, "0"), String(index + 1)] as const)} /></Labelled>
        </div>
        {wrong("when")}
      </fieldset>
      <Labelled label="In your words, if you like" problem={wrong("words")}><textarea {...field("words")} rows={3} maxLength={CLAIM_WORDS_MAX} defaultValue={said?.words ?? ""} /></Labelled>
      <Labelled label="How you know" problem={wrong("source")}><Choice {...field("source")} choices={Object.entries(CLAIM_SOURCES)} chosen={said?.source} /></Labelled>
      <Labelled label="How sure you are" problem={wrong("confidence")}><Choice {...field("confidence")} choices={Object.entries(CLAIM_CONFIDENCES)} chosen={said?.confidence} /></Labelled>
      {problem ? <p role="alert" className="rounded-md bg-risk-wash px-sm py-xs text-control text-risk-ink">{problem.words}</p> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        <PressButton type="submit" tone="primary" busy={busy}>{problem?.code === "unknown" ? "Send again" : "Save"}</PressButton>
        <PressButton disabled={busy} onClick={onClose}>Cancel</PressButton>
      </div>
    </form>
  );
}

const Labelled = ({ label, problem, children }: { label: string; problem?: ReactNode; children: ReactNode }) => <div className="min-w-0"><label className="block text-control">{label}{children}</label>{problem}</div>;

function Choice({ choices, chosen = "", none = "Choose", ...select }: Omit<Parameters<typeof SelectField>[0], "children"> & { choices: readonly (readonly [string, string])[]; chosen?: string; none?: string }) {
  return (
    <SelectField {...select} defaultValue={chosen}>
      <option value="">{none}</option>
      {choices.map(([value, words]) => <option key={value} value={value}>{words}</option>)}
    </SelectField>
  );
}
