import type { ComponentProps } from "react";

import { SelectField } from "@/components/terroir-ui/select-field";

import { RISK_NOTICE, type Problems } from "../people/form-parts";
import { INPUT } from "../setup/setup-api";

export const HIDDEN_CHARACTER = "There is a hidden character in this. Paste it as plain text, or type it again.";

/** A few paragraphs, as `TextField` is for one line. */
export function TextArea({ id, name, label, hint, maxLength, problems, ...field }: {
  id: string; name: string; label: string; /** What to know about it beside how long it can be. */ hint?: string; maxLength: number; defaultValue: string; disabled: boolean; rows?: number; problems: Problems;
}) {
  const own = `${id}-${name}`, problem = problems[name];
  return (
    <div>
      <label className="text-control" htmlFor={own}>{label}</label>
      <p id={`${own}-hint`} className="text-control text-ink-soft">{hint ? `${hint} ` : ""}Up to {maxLength.toLocaleString("en-US")} characters.</p>
      <textarea rows={5} {...field} id={own} name={name} dir="auto" maxLength={maxLength} className={`${INPUT} ${field.rows === undefined ? "min-h-32" : ""} py-xs`}
        aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${own}-hint ${own}-problem` : `${own}-hint`} />
      {problem ? <p id={`${own}-problem`} className={`mt-xs ${RISK_NOTICE}`}>{problem}</p> : null}
    </div>
  );
}

/** One of a few, each with a line about what it means. */
export function ChoiceField<T extends string>({ name, legend, options, chosen, disabled, children }: {
  name: string; legend: string; options: readonly T[]; chosen: T; disabled: boolean; /** The title of an option, and what it means. */ children: (option: T) => readonly [title: string, about: string];
}) {
  return (
    <fieldset disabled={disabled} className="grid gap-xs">
      <legend className="mb-xs text-control">{legend}</legend>
      {options.map((option) => {
        const [title, about] = children(option);
        return (
          <label key={option} className="grid min-h-11 grid-cols-[auto_1fr] items-start gap-x-sm rounded-card border border-rule bg-surface p-sm text-control has-[:checked]:border-mark">
            <input type="radio" name={name} value={option} defaultChecked={option === chosen} className="row-span-2 mt-1 size-5 accent-mark focus-ring" />
            <span className="font-medium">{title}</span>
            <span className="text-ink-soft">{about}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

/** One of many, as `TextField` is for what is typed. */
export function ChoiceList({ id, name, label, hint, problems, children, ...select }: { id: string; name: string; label: string; hint?: string; problems: Problems } & ComponentProps<"select">) {
  const own = `${id}-${name}`, problem = problems[name], tied = [hint ? `${own}-hint` : null, problem ? `${own}-problem` : null].filter(Boolean).join(" ");
  return (
    <div className="min-w-0">
      <label className="text-control" htmlFor={own}>{label}</label>
      {hint ? <p id={`${own}-hint`} className="text-control text-ink-soft">{hint}</p> : null}
      <SelectField {...select} id={own} name={name} className={INPUT} aria-invalid={problem ? true : undefined} aria-describedby={tied || undefined}>{children}</SelectField>
      {problem ? <p id={`${own}-problem`} className={`mt-xs ${RISK_NOTICE}`}>{problem}</p> : null}
    </div>
  );
}
