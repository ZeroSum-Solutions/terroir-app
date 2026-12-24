"use client";

import { useEffect, useRef } from "react";
import { defaultPreference, MODE_CONTENT, PERSONA_MODES, type PersonaMode, type PersonaPreference } from "@/domains/personas/preferences";

/**
 * One question and one tap. `modes` leaves out an experience this account can't open, so nobody picks one that leads nowhere.
 * `counting` adds counting as its own choice, for someone who may count and do other work with wine too.
 * `arrived`: a press on this page brought the person here, so the focus moves to the question.
 * Choosing the saved experience again keeps what was saved with it.
 */
export function PersonaOnboarding({ initial, modes = PERSONA_MODES, counting = false, arrived = false, onComplete }: { initial?: PersonaPreference | null; modes?: readonly PersonaMode[]; counting?: boolean; arrived?: boolean; onComplete: (preference: PersonaPreference) => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (arrived) heading.current?.focus(); }, [arrived]);
  const counts = counting && initial?.mode === "service" && initial.goal === "reconcile";
  const choices = modes.flatMap((mode) => {
    const own = { key: mode as string, words: MODE_CONTENT[mode].onboarding, now: initial?.mode === mode && !counts, preference: defaultPreference(mode) };
    return mode === "service" && counting ? [own, { key: "count", words: "I count stock", now: counts, preference: { ...own.preference, goal: "reconcile" as const } }] : [own];
  });
  return (
    <section>
      <h1 ref={heading} tabIndex={-1} className="focus-ring font-serif text-[clamp(2.75rem,13vw,4.5rem)] font-extrabold leading-[0.95] tracking-[-0.03em] text-balance text-ink">What brings you here?</h1>
      <ul className="mt-2xl divide-y divide-rule-strong border-y border-rule-strong">
        {choices.map(({ key, words, now, preference }) => (
            <li key={key}>
              <button type="button" data-mode={key} aria-current={now || undefined} onClick={() => onComplete(now && initial ? initial : preference)}
                className="flex min-h-[76px] w-full items-center justify-between gap-md py-sm text-left font-serif text-[1.75rem] font-bold leading-[1.05] tracking-tight text-ink transition-transform motion-safe:hover:translate-x-2 focus-ring lg:text-4xl">
                {words}
                {now ? <span className="shrink-0 rounded-pill bg-surface-inverse px-sm py-2xs font-sans text-body-sm font-medium tracking-normal text-on-inverse">Now</span> : null}
              </button>
            </li>
        ))}
      </ul>
      <p className="mt-lg text-control text-ink-soft">This changes what opens first, not your permissions.</p>
    </section>
  );
}
