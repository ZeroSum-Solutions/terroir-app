"use client";

import { useId, useRef, useState, type ChangeEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";

import { INPUT } from "../../setup/setup-api";
import { LearnProblemCard } from "../learn-parts";
import styles from "../learn.module.css";
import { mayBeSaved, useLearnCommand } from "../use-learn-command";
import { draftSlot, keepWords } from "./lesson-draft";

type Option = { value: string; words: string; disabled?: boolean };

/** A label, a line of help, the field, and what is wrong with it once the form was sent. */
export function Field({ name, label, hint, problem, value, rows, options, type = "text", disabled, onType }: {
  name: string; label: string; hint?: string; problem?: string; value: string; rows?: number; options?: Option[]; type?: "text" | "url"; disabled: boolean; onType: (text: string) => void;
}) {
  const id = useId();
  const shared = {
    id, name, value, disabled, "aria-invalid": problem ? true : undefined,
    "aria-describedby": [hint ? `${id}-hint` : null, problem ? `${id}-problem` : null].filter(Boolean).join(" ") || undefined,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => onType(event.target.value),
  };
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-control">{label}</label>
      {hint ? <p id={`${id}-hint`} className="text-body-sm text-ink-soft">{hint}</p> : null}
      {options ? <SelectField {...shared} className={INPUT}>{options.map(({ words, ...option }) => <option key={option.value} {...option}>{words}</option>)}</SelectField>
        : rows ? <textarea {...shared} dir="auto" rows={rows} className={`${INPUT} py-xs`} />
          : <input {...shared} dir={type === "url" ? "ltr" : "auto"} type="text" inputMode={type} autoCapitalize={type === "url" ? "none" : undefined} autoComplete="off" className={INPUT} />}
      {problem ? <div className="mt-xs"><p id={`${id}-problem`} className={`${styles.problem} text-control`}>{problem}</p></div> : null}
    </div>
  );
}

/** In place of a person's own work on a lesson while the server can't say who is here. It gives away nothing they typed. */
export const HELD = {
  form: "The lesson you are writing is still here. You see it again as soon as this page loads.", words: "What you typed is kept in this tab.",
  published: "We don’t know yet if your lesson was published.", changed: "We don’t know yet if your changes were published.", removed: "We don’t know yet if the lesson was removed.",
} as const;
/** The lines of it that count now, or null. */
export const heldLines = (...lines: (string | false | null)[]) => (lines.some(Boolean) ? lines.map((line) => (line ? <p key={line}>{line}</p> : null)) : null);

/** For a press that can't be taken back: it asks once more, in the same place. `about` is the id of the words that say which one, for one of several. */
export function AskFirst({ label, question, yes, no, about, busy = false, onYes }: { label: string; question: string; yes: string; no: string; about?: string; busy?: boolean; onYes: () => void }) {
  const [asking, setAsking] = useState(false);
  const back = useRef(false);
  const id = useId();
  if (!asking) {
    return <PressButton className="justify-self-start" aria-describedby={about} disabled={busy} ref={(button) => { if (back.current) { back.current = false; button?.focus(); } }} onClick={() => setAsking(true)}>{label}</PressButton>;
  }
  return (
    <div role="group" aria-labelledby={id} aria-describedby={about} className="grid w-full gap-sm">
      <p id={id} className="text-control">{question}</p>
      <div className="flex flex-wrap gap-sm">
        <PressButton ref={focusOnce} aria-describedby={id} disabled={busy} onClick={() => { back.current = true; setAsking(false); }}>{no}</PressButton>
        <PressButton tone="danger" busy={busy} onClick={onYes}>{yes}</PressButton>
      </div>
    </div>
  );
}
const focusOnce = (button: HTMLButtonElement | null) => button?.focus();

/** `unsure`: no clear answer came. */
export type RemovalStep = "asked" | "removed" | "unsure";
/** Takes a lesson away from everyone. Its words are gone after that, also for its author. */
export function RemoveLesson({ lessonId, accountId, about, onStep }: { lessonId: string; accountId: string; about?: string; onStep: (step: RemovalStep) => void }) {
  const { send, busy, problem } = useLearnCommand(accountId);
  async function remove() {
    onStep("asked");
    const sent = await send({ kind: "remove", lessonId });
    if (sent?.ok) keepWords(accountId, draftSlot(lessonId), null);
    if (sent && (sent.ok || mayBeSaved(sent))) onStep(sent.ok ? "removed" : "unsure");
  }
  return (
    <div className="grid w-full gap-sm">
      <AskFirst label="Remove this lesson" question="Remove this lesson for everyone? Its words are deleted for good. You can’t undo this." yes="Remove for good" no="Keep it" about={about} busy={busy}
        onYes={() => void remove()} />
      {problem ? <LearnProblemCard problem={problem} /> : null}
    </div>
  );
}
