import type { Ref } from "react";

import { RISK_NOTICE } from "../people/form-parts";
import { INPUT } from "../setup/setup-api";

/** Several lines of words. Shows how much room is left near the end, and what is wrong with them. */
export function WritingField({ id, label, value, most, rows, problem, readOnly, fieldRef, onChange }: {
  id: string; label: string; value: string; most: number; rows: number; problem: string | null; readOnly: boolean;
  fieldRef: Ref<HTMLTextAreaElement>; onChange: (text: string) => void;
}) {
  const isNearEnd = value.length > most - 100;
  return (
    <div className="min-w-0">
      <label className="text-control" htmlFor={id}>{label}</label>
      <textarea id={id} ref={fieldRef} rows={rows} maxLength={most} value={value} readOnly={readOnly} dir="auto" className={`${INPUT} py-sm`}
        aria-invalid={problem ? true : undefined} aria-describedby={[isNearEnd && `${id}-count`, problem && `${id}-problem`].filter(Boolean).join(" ") || undefined}
        onChange={(event) => onChange(event.target.value)} />
      {isNearEnd ? <p id={`${id}-count`} className="text-control text-ink-soft">{value.length} of {most} characters</p> : null}
      {problem ? <p id={`${id}-problem`} role="alert" className={`mt-xs ${RISK_NOTICE}`}>{problem}</p> : null}
    </div>
  );
}
