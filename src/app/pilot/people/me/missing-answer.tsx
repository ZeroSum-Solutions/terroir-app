"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { MyMembership } from "@/domains/pilot/people/port";
import { CARD, useOnClear } from "../../setup/setup-api";
import { ageProblems, termsProblems } from "../field-checks";
import { AgeFields, MemberTerms, RISK_NOTICE, TickField, type Problems } from "../form-parts";
import type { Part } from "./use-answers";

export type Missing = "age" | "outdated" | "withdrawn";
/** The one answer to ask for now: the age first, as the server does. Null when nothing is missing. */
export function missingAnswer(me: Extract<MyMembership, { state: "joined" }>): Missing | null {
  return !me.ageConfirmed ? "age" : me.consent === "given" ? null : me.consent;
}

export const WORDS: Record<Missing, { title: string; line: string; button: string; done: string }> = {
  age: {
    title: "Confirm your age", button: "Confirm my age", done: "Your age is confirmed.",
    line: "The age rule changed after you last answered. Until you answer, you can't look people up, share anything new, change your name or open your profile to more people.",
  },
  outdated: {
    title: "Read the new terms", button: "Agree to the terms", done: "You agreed to the member terms.",
    line: "The member terms changed after you agreed. Until you agree, you can't share anything new, change your name or open your profile to more people. What you shared before stays as it is.",
  },
  withdrawn: {
    title: "Agree to the terms again", button: "Agree to the terms", done: "You agreed to the member terms.",
    line: "You took back your agreement, so nobody else sees your profile or what you shared, except moderators for something that was reported. Until you agree, you can't share anything new, change your name or open your profile to more people. Agreeing again brings it all back.",
  },
};

/** Asks for the one answer that a member still owes. It is never filled in for them. */
export function MissingAnswer({ missing, hidden, cleared, sending, why, onSend, onHush }: Part & {
  missing: Missing;
  /** They took back their agreement, which matters more than the answer asked for here. */
  hidden: boolean;
  cleared: number;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [problems, setProblems] = useState<Problems>({});
  useOnClear(cleared, () => { form.current?.reset(); setProblems({}); });
  const words = WORDS[missing], own = sending === "this";

  async function answer(event: FormEvent) {
    event.preventDefault();
    const typed = new FormData(form.current!);
    const found = missing === "age" ? ageProblems(typed) : termsProblems(typed);
    flushSync(() => { setProblems(found); onHush(); });
    const first = Object.keys(found).find((name) => found[name]);
    if (first) { (form.current?.elements.namedItem(first) as HTMLElement | null)?.focus(); return; }
    if (await onSend(String(typed.get("country")))) return;
    // The button loses the focus while it is busy, and trying again is what comes next.
    if (document.activeElement === document.body) form.current?.querySelector<HTMLElement>("[type=submit]")?.focus();
  }

  return (
    <form ref={form} onSubmit={(event) => void answer(event)} noValidate aria-label={words.title} aria-busy={own || undefined} className={`${CARD} grid gap-md`}>
      <h2 className="font-serif text-subheading">{words.title}</h2>
      <p className="text-control">{words.line}</p>
      {hidden && missing !== "withdrawn" ? <p className="text-control">You also took back your agreement to the member terms, so nobody else sees your profile now. That question comes next.</p> : null}
      {missing === "age" ? <AgeFields id={id} problems={problems} disabled={sending !== null} /> : <>
        <MemberTerms />
        <TickField id={id} name="agreed" problems={problems} disabled={sending !== null}>I agree to the member terms</TickField>
      </>}
      {why ? <p role="alert" className={RISK_NOTICE}>{why}</p> : null}
      <PressButton type="submit" tone="primary" size="lg" className="w-full sm:w-auto sm:justify-self-start" busy={own} disabled={sending !== null}>{own ? "Saving…" : words.button}</PressButton>
    </form>
  );
}
