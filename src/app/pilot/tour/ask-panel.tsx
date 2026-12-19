"use client";

import { useId, useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowRight, ArrowUp, MapPin } from "lucide-react";
import { CapsuleThumb } from "@/components/terroir-ui/capsule-thumb";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { AskPanelProps, TourPanelProps, TourRole, TourWine } from "./types";
import { answer, label, LIMIT, samples, SCREEN_LABEL, windowText, type Focus } from "./answers";
import { plural, usd } from "./windows";

type CardProps = Pick<TourPanelProps, "openWine" | "propose" | "role" | "currentYear"> & {
  wine: TourWine;
  focus: Focus;
};

/** The one line a card leads with, chosen by what the question was about. */
function focusLine(w: TourWine, focus: Focus, role: TourRole, currentYear: number) {
  if (focus === "pairing") return `Listed with ${w.pairing.replace(/\.$/, "")}`;
  if (focus === "glass") {
    const open = w.remaining > 0 ? `${w.remaining} ml left in the open bottle` : "no bottle open";
    return `${usd.format(w.glass)} a glass, ${open}`;
  }
  if (focus === "value" && role !== "staff") {
    const paid = role === "collector" ? "paid" : "at cost";
    return `${usd.format(w.bottles * w.cost)} ${paid}, ${usd.format(w.cost)} a bottle`;
  }
  return windowText(w, currentYear);
}

function Fact({ term, keyFact, children }: { term: string; keyFact: boolean; children: ReactNode }) {
  return (
    <div
      className={
        keyFact
          ? "flex flex-col gap-2xs rounded-md border border-rule-strong bg-wash px-xs py-2xs"
          : "flex flex-col gap-2xs rounded-md border border-transparent px-xs py-2xs"
      }
    >
      <dt className="text-micro uppercase tracking-[0.13em] text-grey">{term}</dt>
      <dd className="tabular inline-flex items-center gap-2xs text-body-sm font-medium text-ink">{children}</dd>
    </div>
  );
}

function AnswerCard({ wine: w, focus, role, currentYear, openWine, propose }: CardProps) {
  const name = label(w);
  const inWindow = w.from <= currentYear && w.until >= currentYear;
  const past = w.until < currentYear;
  const canDrink = role === "collector" && inWindow && w.bottles > 0;
  const canOpen = role !== "collector" && inWindow && w.glass > 0 && w.remaining === 0 && w.bottles > 0;
  const windowFocus = focus === "bin" || focus === "qty" || focus === "window";

  return (
    <li className="card-surface flex flex-col gap-sm rounded-card p-md">
      <div className="flex items-start gap-sm">
        <CapsuleThumb label={name} />
        <div className="min-w-0 flex-1">
          <h3 className="font-serif text-subheading text-ink">{w.name}</h3>
          <p className="text-body-sm text-ink-soft">
            {w.producer} · {w.vintage} · {w.grape}
          </p>
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-xs">
        <Fact term="Bin" keyFact={focus === "bin"}>
          <MapPin size={14} aria-hidden="true" />
          {w.bin}
        </Fact>
        <Fact term="Sealed" keyFact={focus === "qty"}>
          {w.bottles}
        </Fact>
        <Fact term={w.remaining > 0 ? "Open" : role === "collector" ? "Value" : "Price"} keyFact={false}>
          {w.remaining > 0 ? `${w.remaining} ml` : usd.format(w.price)}
        </Fact>
      </dl>
      <p className="flex items-center gap-xs text-body-sm text-ink">
        {past && windowFocus ? (
          <span className="inline-block size-2 shrink-0 rounded-pill bg-risk-ink" aria-hidden="true" />
        ) : null}
        {focusLine(w, focus, role, currentYear)}
      </p>
      <div className="flex flex-wrap gap-xs">
        <PressButton onClick={() => openWine(w.id)}>
          Details<span className="sr-only"> for {name}</span>
        </PressButton>
        {canDrink ? (
          <PressButton tone="primary" onClick={() => propose(w.id, "drink", 1)}>
            Drink one<span className="sr-only">, {name}</span>
          </PressButton>
        ) : null}
        {canOpen ? (
          <PressButton tone="primary" onClick={() => propose(w.id, "open", 1)}>
            Open a bottle<span className="sr-only">, {name}</span>
          </PressButton>
        ) : null}
      </div>
    </li>
  );
}

export function AskPanel({ wines, role, currentYear, openWine, go, propose, query, remember }: AskPanelProps) {
  const inputId = useId();
  const [draft, setDraft] = useState(query);
  const [asked, setAsked] = useState(() => query.trim());
  const [turn, setTurn] = useState(0);

  const ideas = useMemo(() => samples(role, wines, currentYear), [role, wines, currentYear]);
  const result = useMemo(
    () => (asked ? answer(asked, wines, role, currentYear) : null),
    [asked, wines, role, currentYear],
  );
  const shown = result ? result.wines.slice(0, LIMIT) : [];
  const more = result ? result.wines.length - shown.length : 0;
  const sealed = wines.reduce((n, w) => n + w.bottles, 0);
  const next = result?.next;

  function run(text: string) {
    const clean = text.trim();
    if (!clean) return;
    remember(clean);
    setDraft(clean);
    setAsked(clean);
    setTurn((n) => n + 1);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run(draft);
  }

  return (
    <div className="flex min-w-0 flex-col gap-lg">
      <form role="search" onSubmit={submit} className="flex items-end gap-xs">
        <div className="flex min-w-0 flex-1 flex-col gap-2xs">
          <label htmlFor={inputId} className="text-caption font-medium uppercase tracking-[0.18em] text-grey">
            Ask about the wines
          </label>
          <input
            id={inputId}
            type="text"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="A dish, a bin, a bottle"
            autoComplete="off"
            enterKeyHint="search"
            className="focus-ring min-h-11 w-full min-w-0 rounded-pill border border-edge bg-surface px-md text-body text-ink placeholder:text-grey"
          />
        </div>
        <PressButton
          type="submit"
          tone="primary"
          disabled={!draft.trim()}
          className="inline-flex items-center gap-2xs"
        >
          <ArrowUp size={18} aria-hidden="true" />
          Ask
        </PressButton>
      </form>

      <div role="status" aria-live="polite">
        {result ? (
          <div key={turn} className="flex flex-col gap-2xs">
            <p className="text-caption uppercase tracking-[0.13em] text-grey">{asked}</p>
            <p className="font-serif text-heading-sm text-ink">{result.lead}</p>
            {result.detail ? <p className="text-body-sm text-ink-soft">{result.detail}</p> : null}
          </div>
        ) : null}
      </div>

      {result && shown.length > 0 ? (
        <ul key={`list-${turn}`} aria-label="Wines in this answer" className="grid gap-md sm:grid-cols-2">
          {shown.map((w) => (
            <AnswerCard
              key={w.id}
              wine={w}
              focus={result.focus}
              role={role}
              currentYear={currentYear}
              openWine={openWine}
              propose={propose}
            />
          ))}
        </ul>
      ) : null}

      {result && (more > 0 || next) ? (
        <div className="flex flex-wrap items-center justify-between gap-sm">
          {more > 0 ? <p className="text-body-sm text-grey">{plural(more, "more wine")} not shown.</p> : null}
          {next ? (
            <PressButton onClick={() => go(next)} className="inline-flex items-center gap-2xs">
              {SCREEN_LABEL[next]}
              <ArrowRight size={16} aria-hidden="true" />
            </PressButton>
          ) : null}
        </div>
      ) : null}

      <section aria-labelledby={`${inputId}-ideas`} className="flex flex-col gap-xs">
        {result ? null : (
          <p className="text-body-sm text-ink-soft">
            {plural(wines.length, "wine")} and {plural(sealed, "sealed bottle")} on the list. Ask in plain words.
          </p>
        )}
        <h2 id={`${inputId}-ideas`} className="text-caption font-medium uppercase tracking-[0.18em] text-grey">
          {result ? "More to ask" : "Questions to try"}
        </h2>
        <ul className="flex flex-col gap-xs">
          {ideas.map((idea) => (
            <li key={idea}>
              <button
                type="button"
                aria-current={idea === asked ? "true" : undefined}
                onClick={() => run(idea)}
                className="focus-ring flex min-h-11 w-full items-center justify-between gap-sm rounded-md border border-rule bg-surface px-md py-xs text-left text-body-sm text-ink hover:bg-surface-raised aria-[current=true]:border-rule-strong aria-[current=true]:bg-wash"
              >
                <span>{idea}</span>
                <ArrowUp size={16} aria-hidden="true" className="shrink-0 text-grey" />
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
