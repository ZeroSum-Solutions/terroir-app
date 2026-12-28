import type { ReactNode } from "react";

import { SelectField } from "@/components/terroir-ui/select-field";

/** Words about what went wrong. */
export const RISK = "rounded-md bg-risk-wash px-sm py-xs text-control text-risk-ink";
/** Why a form keeps the person on the page. */
export const leaveWords = (busy: boolean, unsure: boolean) => (busy ? "This is still being sent. Wait for the answer, then leave."
  : unsure ? "We don’t know yet if this was saved. Send it again or close it before you leave this page." : "Save this or cancel it before you leave this page.");

export const Labelled = ({ label, problem, children }: { label: string; problem?: ReactNode; children: ReactNode }) => <div className="min-w-0"><label className="block text-control">{label}{children}</label>{problem}</div>;

export function Choice({ choices, chosen = "", none = "Choose", ...select }: Omit<Parameters<typeof SelectField>[0], "children"> & {
  choices: readonly (readonly [string, string])[]; chosen?: string; /** The words for no choice, or null when there is always one. */ none?: string | null;
}) {
  return (
    <SelectField {...select} defaultValue={chosen}>
      {none === null ? null : <option value="">{none}</option>}
      {choices.map(([value, words]) => <option key={value} value={value}>{words}</option>)}
    </SelectField>
  );
}
