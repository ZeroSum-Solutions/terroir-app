"use client";

import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import type { Problems } from "../people/form-parts";

/**
 * What is wrong with the fields of a form, by name, and a `line` for beside its button. The first of them takes the focus once
 * it names its problem. That says nothing to somebody who is in that field already, so the line does. A new `start` is a form
 * that starts over, with nothing wrong.
 */
export function useFieldProblems(start = 0): {
  problems: Problems; line: ReactNode; /** Answers whether anything is wrong. */ refuse: (form: HTMLFormElement, found: Problems) => boolean;
  /** For a field that is right again before the next press. */ mend: (name: string) => void;
} {
  const [wrong, setWrong] = useState<{ start: number; problems: Problems; said: boolean }>({ start, problems: {}, said: false });
  const { problems, said } = wrong.start === start ? wrong : { problems: {}, said: false };
  function refuse(form: HTMLFormElement, found: Problems) {
    const first = Object.keys(found).find((name) => found[name]);
    // It goes first, because the same words twice are read out once.
    flushSync(() => setWrong({ start, problems, said: false }));
    flushSync(() => setWrong({ start, problems: found, said: first !== undefined }));
    if (first) (form.elements.namedItem(first) as HTMLElement).focus();
    return first !== undefined;
  }
  function mend(name: string) {
    setWrong((before) => {
      if (!before.problems[name]) return before;
      const problems = { ...before.problems, [name]: null };
      return { ...before, problems, said: before.said && Object.values(problems).some(Boolean) };
    });
  }
  return { problems, refuse, mend, line: said ? <p role="alert" className="text-control text-risk-ink">Nothing was sent. Check what is marked above.</p> : null };
}
