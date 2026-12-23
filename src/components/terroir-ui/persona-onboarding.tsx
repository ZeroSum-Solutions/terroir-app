"use client";

import { useEffect, useRef } from "react";
import { defaultPreference, MODE_CONTENT, PERSONA_MODES, type PersonaMode, type PersonaPreference } from "@/domains/personas/preferences";

/**
 * One question and one tap. `modes` leaves out an experience this account can't open, so nobody picks one that leads nowhere.
 * Choosing the saved experience again keeps what was saved with it.
 */
export function PersonaOnboarding({ initial, modes = PERSONA_MODES, onComplete }: { initial?: PersonaPreference | null; modes?: readonly PersonaMode[]; onComplete: (preference: PersonaPreference) => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <section>
      <h1 ref={heading} tabIndex={-1} className="font-serif text-[clamp(2.75rem,13vw,4.5rem)] font-extrabold leading-[0.95] tracking-[-0.03em] text-balance text-ink outline-none!">What brings you here?</h1>
      <ul className="mt-2xl divide-y divide-rule-strong border-y border-rule-strong">
        {modes.map((mode) => {
          const now = initial?.mode === mode;
          return (
            <li key={mode}>
              <button type="button" data-mode={mode} aria-current={now || undefined} onClick={() => onComplete(now && initial ? initial : defaultPreference(mode))}
                className="flex min-h-[76px] w-full items-center justify-between gap-md py-sm text-left font-serif text-[1.75rem] font-bold leading-[1.05] tracking-tight text-ink transition-transform hover:translate-x-2 motion-reduce:transform-none focus-ring lg:text-4xl">
                {MODE_CONTENT[mode].onboarding}
                {now ? <span className="shrink-0 rounded-pill bg-surface-inverse px-sm py-2xs font-sans text-body-sm font-medium tracking-normal text-on-inverse">Now</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-lg text-control text-ink-soft">This changes what opens first, not your permissions.</p>
    </section>
  );
}
