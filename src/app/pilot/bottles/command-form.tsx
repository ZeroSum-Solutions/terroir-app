"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { BottleCommand, BottleReceipt } from "@/domains/pilot/bottles/port";

import { CARD, INPUT, useLeaveGuardWithWords } from "../setup/setup-api";
import { leaveWords, RISK } from "./claim-form";
import type { useBottleCommand } from "./use-bottle-command";

/** The command for what a form says, or what is still wrong with it, in the order of its fields. */
export type Checked = { command: BottleCommand } | { problems: Readonly<Record<string, string>> };
type Fields = { /** What a field needs beside its own words. */ field: (name: string) => object; /** The problem with it, to stand below it. */ wrong: (name: string) => ReactNode };

/**
 * A form for one command about the bottle. After a refusal it stays open with what was typed. After an answer that never came only
 * the same request can be sent again, so it is done once.
 */
export function CommandForm({ title, note, saves, doubt, command: { send, busy, problem }, check, over = null, onDone, onRefused, onClose, children }: {
  title: string; /** What the person should know before they send it. */ note: string; /** The words on the button. */ saves: string;
  /** For when the request whose answer is unknown can't be sent again, because its form is gone. */ doubt: string;
  /** The page holds it, so a request whose answer is unknown keeps its key when the form is gone. */ command: ReturnType<typeof useBottleCommand>;
  /** `isTold`: the person knows that the bottle changed, so what the page shows now is what they saw. */ check: (form: FormData, isTold: boolean) => Checked;
  /** Why it can't be done any more, as the page has the bottle now. */ over?: string | null;
  onDone: (receipt: BottleReceipt) => void; /** The bottle may not be as it is on screen. */ onRefused: () => void; onClose: () => void; children: (fields: Fields) => ReactNode;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null), heading = useRef<HTMLHeadingElement>(null), save = useRef<HTMLButtonElement>(null), end = useRef<HTMLParagraphElement>(null);
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({});
  const [typed, setTyped] = useState(false);
  const [sent, setSent] = useState<BottleCommand | null>(null);
  const unsure = problem?.code === "unknown" && sent !== null;
  // One that was sent is asked for until its answer is known: it can be what changed the bottle.
  const isOver = over !== null && !busy && !unsure;
  const held = useLeaveGuardWithWords((typed && !isOver) || busy || unsure, leaveWords(busy, unsure));
  useEffect(() => { heading.current?.focus(); }, []);
  // The button is off while it is busy, and that drops the keyboard's place.
  useEffect(() => { if (problem && document.activeElement === document.body) save.current?.focus(); }, [problem]);
  useEffect(() => { if (isOver && document.activeElement === document.body) end.current?.focus(); }, [isOver]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.current || isOver) return;
    if (unsure) return void deliver(sent);
    const checked = check(new FormData(form.current), problem?.code === "BOTTLES_CHANGED");
    // Drawn before the focus moves, so the field already names its problem, and drawn anew so it is said each time.
    flushSync(() => setProblems({}));
    if ("command" in checked) return void deliver(checked.command);
    flushSync(() => setProblems(checked.problems));
    form.current.querySelector<HTMLElement>(`[name="${Object.keys(checked.problems)[0]}"]`)?.focus();
  }
  async function deliver(command: BottleCommand) {
    setSent(command);
    const receipt = await send(command);
    if (receipt) onDone(receipt); else onRefused();
  }

  const drawn = new Set<string>();
  const field = (name: string) => {
    drawn.add(name);
    return { name, disabled: busy || unsure, className: INPUT, "aria-invalid": problems[name] ? true : undefined, "aria-describedby": problems[name] ? `${id}-${name}` : undefined };
  };
  const wrong = (name: string) => (problems[name] ? <p id={`${id}-${name}`} className={`mt-xs ${RISK}`}>{problems[name]}</p> : null);
  const fields = children({ field, wrong });
  // A field can go with its problem when another one changes.
  const isStopped = Object.keys(problems).some((name) => drawn.has(name));
  return (
    <form ref={form} noValidate aria-labelledby={`${id}-title`} onSubmit={submit} onChange={() => setTyped(true)} className={`${CARD} grid w-full gap-md`}>
      <h2 id={`${id}-title`} ref={heading} tabIndex={-1} className="font-serif text-subheading font-bold focus-ring">{title}</h2>
      {fields}
      {isOver ? null : <p id={`${id}-note`} className="text-control text-ink-soft">{note}</p>}
      {problem ? <p role="alert" className={RISK}>{problem.code === "unknown" && !unsure ? doubt : problem.words}</p> : null}
      {isOver ? <p ref={end} tabIndex={-1} role="alert" className={`${RISK} focus-ring`}>{over}</p> : isStopped ? <p role="alert" className={RISK}>Nothing was sent. Check the fields marked above.</p> : null}
      {held}
      <div className="flex flex-wrap gap-sm">
        {isOver ? null : <PressButton ref={save} type="submit" tone="primary" aria-describedby={`${id}-note`} busy={busy}>{unsure ? "Send again" : saves}</PressButton>}
        <PressButton disabled={busy} onClick={onClose}>{unsure || isOver ? "Close" : "Cancel"}</PressButton>
      </div>
    </form>
  );
}
