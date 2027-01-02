import { useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { feedQuerySchema } from "@/domains/pilot/feed/port";
import { VINTAGE_MAX, VINTAGE_MIN } from "@/domains/pilot/wines/port";
import { RISK_NOTICE } from "../people/form-parts";
import { INPUT } from "../setup/setup-api";
import type { Years } from "./feed-api";

const FIELDS = [["fromYear", "From year"], ["toYear", "To year"]] as const;
const textOf = (years: Years | null) => ({ fromYear: String(years?.fromYear ?? ""), toYear: String(years?.toYear ?? "") });

/** What the list of everything is called while it holds only the posts that name a wine of these years. */
export function yearsTitle({ fromYear: from, toYear: to }: Years): string {
  const years = to === undefined ? `since ${from}` : from === undefined ? `up to ${to}` : from === to ? `of ${from}` : `of ${from}–${to}`;
  return `Posts with wines ${years}`;
}
export const NONE_OF_THESE_YEARS = "No post that you can read names a wine of these years.";

/** Asks Terroir for the posts that name an old wine, or a new one, and not only for those that are loaded. It is closed at first. Nothing is asked before the button is pressed. */
export function YearsFilter({ value, onChange }: { value: Years | null; onChange: (years: Years | null) => void }) {
  const id = useId(), part = useRef<HTMLDetailsElement>(null), summary = useRef<HTMLElement>(null);
  const [fields, setFields] = useState(() => textOf(value)), [problem, setProblem] = useState<string | null>(null);
  // The years can also go because the person chose another list, or shared a post.
  const [last, setLast] = useState(value);
  if (last !== value) { setLast(value); setFields(textOf(value)); setProblem(null); }

  function submit(event: FormEvent) {
    event.preventDefault();
    const typed = Object.fromEntries(Object.entries(fields).map(([key, text]) => [key, text.trim()]).filter(([, text]) => text !== ""));
    if (Object.keys(typed).length === 0 && value === null) return setProblem("Type one year, or both.");
    const asked = feedQuerySchema.safeParse({ view: "latest", ...typed });
    if (!asked.success || asked.data.view !== "latest") return setProblem(`Give years between ${VINTAGE_MIN} and ${VINTAGE_MAX}, the earlier one first.`);
    const { fromYear, toYear } = asked.data;
    setProblem(null);
    // It closes again, so that the posts come into sight on a phone. What had the focus goes with it.
    summary.current?.focus();
    if (part.current) part.current.open = false;
    onChange(fromYear === undefined && toYear === undefined ? null : { ...(fromYear === undefined ? {} : { fromYear }), ...(toYear === undefined ? {} : { toYear }) });
  }
  return (
    <div className="grid justify-items-start gap-xs">
      <details ref={part} className="w-full">
        <summary ref={summary} className="min-h-11 cursor-pointer py-2.5 text-control font-medium focus-ring">Find posts by vintage</summary>
        <form role="search" aria-label="Find posts by vintage" onSubmit={submit} noValidate className="grid gap-sm pb-xs">
          <p id={`${id}-hint`} className="text-control text-ink-soft">Shows the posts that name a wine with its year. One year is enough.</p>
          <div className="grid grid-cols-2 gap-sm">
            {FIELDS.map(([key, label]) => (
              <div key={key} className="min-w-0">
                <label htmlFor={`${id}-${key}`} className="text-control">{label}</label>
                <input id={`${id}-${key}`} type="text" inputMode="numeric" maxLength={4} autoComplete="off" enterKeyHint="search" className={INPUT} value={fields[key]}
                  onChange={({ target }) => { setProblem(null); setFields((before) => ({ ...before, [key]: target.value })); }}
                  aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-hint ${id}-problem` : `${id}-hint`} />
              </div>
            ))}
          </div>
          {problem ? <p id={`${id}-problem`} role="alert" className={RISK_NOTICE}>{problem}</p> : null}
          <PressButton type="submit" className="justify-self-start">Show posts</PressButton>
        </form>
      </details>
      {/* It goes with the press, so the focus moves first. */}
      {value ? <PressButton size="sm" onClick={() => { summary.current?.focus(); onChange(null); }}>Show all posts</PressButton> : null}
    </div>
  );
}
