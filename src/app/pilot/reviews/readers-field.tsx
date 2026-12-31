import type { Ref } from "react";

import { AUDIENCES, type Audience } from "@/domains/pilot/people/port";
import { RISK_NOTICE } from "../people/form-parts";

/** Who can read a review. Not the words of a post: a visitor can read a review on the wine's page now. */
const LEVELS: Record<Audience, { name: string; line: string }> = {
  everyone: { name: "Everyone", line: "Anyone who opens the wine's page, also without an account." },
  members: { name: "Members", line: "Anyone who has joined Terroir." },
  followers: { name: "Followers", line: "People who follow you, and anyone who follows you later." },
  only_me: { name: "Only me", line: "Nobody else sees it." },
};

/** Nothing is chosen for the person. */
export function ReadersField({ id, value, disabled, problem, firstRef, onChange }: {
  id: string; value: Audience | null; disabled: boolean; problem: string | null; firstRef: Ref<HTMLInputElement>; onChange: (audience: Audience) => void;
}) {
  return (
    <fieldset className="w-full" disabled={disabled} aria-describedby={problem ? `${id}-problem` : undefined}>
      <legend className="mb-xs text-control font-semibold">Who can read it</legend>
      {problem ? <p id={`${id}-problem`} role="alert" className={RISK_NOTICE}>{problem}</p> : null}
      {AUDIENCES.map((level, index) => (
        <label key={level} htmlFor={`${id}-${level}`} className="grid min-h-11 grid-cols-[auto_1fr] items-start gap-x-sm border-rule py-sm text-control not-last:border-b">
          <input id={`${id}-${level}`} ref={index === 0 ? firstRef : undefined} type="radio" name={`${id}-readers`} value={level} checked={value === level} onChange={() => onChange(level)} className="row-span-2 mt-0.5 size-5 focus-ring" />
          <span className="font-medium">{LEVELS[level].name}</span>
          <span className="text-ink-soft">{LEVELS[level].line}</span>
        </label>
      ))}
    </fieldset>
  );
}
