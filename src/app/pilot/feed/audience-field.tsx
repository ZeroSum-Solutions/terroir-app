import type { Ref } from "react";

import type { Audience } from "@/domains/pilot/people/port";
import { RISK_NOTICE } from "../people/form-parts";
import { POST_AUDIENCE_WORDS } from "./feed-words";

/** Who can read it. Nothing is chosen for the person. */
export function AudienceField({ id, legend, levels, value, disabled, problem = null, firstRef, onChange }: {
  id: string; legend: string; levels: readonly Audience[]; value: Audience | null; disabled: boolean; problem?: string | null;
  firstRef?: Ref<HTMLInputElement>; onChange: (audience: Audience) => void;
}) {
  return (
    <fieldset className="grid gap-xs" disabled={disabled} aria-describedby={problem ? `${id}-problem` : undefined}>
      <legend className="mb-xs text-control">{legend}</legend>
      {problem ? <p id={`${id}-problem`} role="alert" className={RISK_NOTICE}>{problem}</p> : null}
      {levels.map((level, index) => (
        <label key={level} htmlFor={`${id}-${level}`} className="grid min-h-11 grid-cols-[auto_1fr] items-start gap-x-sm rounded-card border border-rule p-sm text-control has-[:checked]:border-mark">
          <input id={`${id}-${level}`} ref={index === 0 ? firstRef : undefined} type="radio" name={`${id}-audience`} value={level} checked={value === level} onChange={() => onChange(level)} className="row-span-2 mt-0.5 size-5 focus-ring" />
          <span className="font-medium">{POST_AUDIENCE_WORDS[level].name}</span>
          <span className="text-ink-soft">{POST_AUDIENCE_WORDS[level].line}</span>
        </label>
      ))}
    </fieldset>
  );
}
