"use client";

import { useId, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { FIND_TEXT_MAX, findTextSchema, VINTAGE_MAX, VINTAGE_MIN, WINE_STYLES, type WineStyle } from "@/domains/pilot/wines/port";
import { RISK_NOTICE } from "../people/form-parts";
import { INPUT } from "../setup/setup-api";
import { findAddress, isAskable, type Asked, type AskedKey } from "./find-address";
import { QuickStarts } from "./quick-starts";
import { useChoices } from "./use-found";

type Option = { value: string; words: string };
const FACTS: readonly AskedKey[] = ["style", "country", "region", "grape", "fromYear", "toYear", "order"];
const counted = (all: { value: string; wines: number }[] = []): Option[] => all.map(({ value, wines }) => ({ value, words: `${value} (${wines})` }));

/** Words, and below them what to browse by. Nothing is looked for before the button is pressed. */
export function FindForm({ asked, onFind }: { asked: Asked; onFind: (asked: Asked) => void }) {
  const id = useId();
  const [fields, setFields] = useState<Asked>(asked);
  const [problem, setProblem] = useState<{ field: "text" | "years"; words: string } | null>(null);
  // Back and a link change the address, and the fields with it.
  const address = findAddress(asked);
  const [shown, setShown] = useState(address);
  if (shown !== address) { setShown(address); setFields(asked); setProblem(null); }
  const choices = useChoices(fields.country ?? "");
  // A style alone is what a tile asks for. Its wines come first then, not the other choices.
  const isNarrowed = FACTS.some((key) => key !== "style" && asked[key] !== undefined);

  const change = (key: AskedKey) => ({ target }: { target: { value: string } }) => {
    setProblem(null);
    // The regions are those of one country.
    setFields((before) => ({ ...before, [key]: target.value, ...(key === "country" ? { region: "" } : {}) }));
  };
  function submit(event: FormEvent) {
    event.preventDefault();
    const next = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value !== "")) as Asked;
    const { text, ...rest } = next;
    if (text !== undefined && !findTextSchema.safeParse(text).success) return setProblem({ field: "text", words: "These words can’t be read. Type them again." });
    if (!isAskable(rest)) return setProblem({ field: "years", words: `Give years between ${VINTAGE_MIN} and ${VINTAGE_MAX}, the earlier one first.` });
    setProblem(null);
    onFind(next);
  }

  const select = (key: AskedKey, label: string, any: string, options: Option[]) => {
    const value = fields[key] ?? "", isListed = value === "" || options.some((option) => option.value === value);
    return (
      <div className="min-w-0">
        <label htmlFor={`${id}-${key}`} className="text-control">{label}</label>
        <SelectField id={`${id}-${key}`} className={INPUT} value={value} onChange={change(key)}>
          <option value="">{any}</option>
          {isListed ? null : <option value={value}>{key === "style" ? WINE_STYLES[value as WineStyle] : value}</option>}
          {options.map((option) => <option key={option.value} value={option.value}>{option.words}</option>)}
        </SelectField>
      </div>
    );
  };
  const year = (key: "fromYear" | "toYear", label: string) => (
    <div className="min-w-0">
      <label htmlFor={`${id}-${key}`} className="text-control">{label}</label>
      <input id={`${id}-${key}`} type="text" inputMode="numeric" maxLength={4} autoComplete="off" className={INPUT} value={fields[key] ?? ""} onChange={change(key)}
        aria-invalid={problem?.field === "years" || undefined} aria-describedby={problem?.field === "years" ? `${id}-years-problem` : undefined} />
    </div>
  );
  const styles = choices?.styles.map(({ value, wines }) => ({ value, words: `${WINE_STYLES[value]} (${wines})` })) ?? [];
  return (
    <form role="search" onSubmit={submit} noValidate className="grid gap-md">
      <div>
        <label htmlFor={`${id}-text`} className="text-control">Producer, wine or year</label>
        <input id={`${id}-text`} type="text" maxLength={FIND_TEXT_MAX} autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search" className={INPUT}
          value={fields.text ?? ""} onChange={change("text")} aria-invalid={problem?.field === "text" || undefined} aria-describedby={`${id}-text-hint${problem?.field === "text" ? ` ${id}-text-problem` : ""}`} />
        <p id={`${id}-text-hint`} className="mt-xs text-control text-ink-soft">Nearly right is enough. Leave it empty to see the wines that members added.</p>
        {problem?.field === "text" ? <p id={`${id}-text-problem`} role="alert" className={`mt-xs ${RISK_NOTICE}`}>{problem.words}</p> : null}
      </div>
      <details open={isNarrowed || undefined}>
        <summary className="text-control font-medium">Browse by style, place, grape or year</summary>
        <div className="mt-sm grid gap-md sm:grid-cols-2">
          {select("style", "Style", "Any style", styles)}
          {select("country", "Country", "Any country", counted(choices?.countries))}
          {select("region", "Region", "Any region", counted(choices?.regions))}
          {select("grape", "Grape", "Any grape", counted(choices?.grapes))}
          {year("fromYear", "From year")}
          {year("toYear", "To year")}
          {select("order", "Order", "Best match, then producer", [{ value: "oldest", words: "Oldest vintage first" }, { value: "newest", words: "Newest vintage first" }])}
        </div>
        {problem?.field === "years" ? <p id={`${id}-years-problem`} role="alert" className={`mt-sm ${RISK_NOTICE}`}>{problem.words}</p> : null}
      </details>
      <PressButton type="submit" tone="primary" size="lg" className="justify-self-start">Find wines</PressButton>
      {address === findAddress({}) && choices ? <QuickStarts styles={choices.styles.map(({ value }) => value)} /> : null}
    </form>
  );
}
