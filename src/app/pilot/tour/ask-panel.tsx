"use client";

import { useId, useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowRight, ArrowUp, MapPin, Sparkles } from "lucide-react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import type { AskPanelProps, TourPanelProps, TourRole, TourWine } from "./types";
import { answer, label, LIMIT, samples, SCREEN_LABEL, windowText, type Focus } from "./answers";
import { plural, usd } from "./windows";

type CardProps = Pick<TourPanelProps, "openWine" | "propose" | "role" | "currentYear"> & {
  wine: TourWine;
  focus: Focus;
};

/** The one line a card leads with, chosen by what the question was about. */
function focusLine(w: TourWine, focus: Focus, role: TourRole, currentYear: number) {
  if (focus === "pairing") return `Suggested with ${w.pairing.replace(/\.$/, "")}`;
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
          ? "flex flex-col gap-0.5 rounded-[14px] border border-rule-strong bg-surface-sunken px-sm py-xs"
          : "flex flex-col gap-0.5 rounded-[14px] border border-rule/70 bg-surface-raised px-sm py-xs"
      }
    >
      <dt className="text-[11px] font-semibold uppercase tracking-[0.12em] text-grey">{term}</dt>
      <dd className="tabular inline-flex items-center gap-1 text-body-sm font-semibold text-ink">{children}</dd>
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
    <li className="prism-card tour-bento tour-bento-lift flex min-w-0 flex-col gap-sm rounded-[22px] p-md">
      <div className="min-w-0">
        <h3 className="font-serif text-subheading text-ink">{w.name}</h3>
        <p className="mt-0.5 text-body-sm text-ink-soft">
          {w.producer} · {w.vintage} · {w.grape}
        </p>
      </div>
      <dl className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-xs">
        <Fact term="Bin" keyFact={focus === "bin"}>
          <MapPin size={13} aria-hidden="true" className="text-grey" />
          {w.bin}
        </Fact>
        <Fact term="Sealed" keyFact={focus === "qty"}>
          {w.bottles}
        </Fact>
        <Fact term={w.remaining > 0 ? "Open" : role === "collector" ? "Value" : "Price"} keyFact={false}>
          {w.remaining > 0 ? `${w.remaining} ml` : usd.format(w.price)}
        </Fact>
      </dl>
      <p className={past && windowFocus ? "text-body-sm font-medium text-risk-ink" : "text-body-sm text-ink-soft"}>
        {focusLine(w, focus, role, currentYear)}
      </p>
      <div className="flex flex-wrap gap-xs pt-2xs">
        <PressButton size="sm" onClick={() => openWine(w.id)} className="prism-glass-btn font-medium">
          Details<span className="sr-only"> for {name}</span>
        </PressButton>
        {canDrink ? (
          <PressButton size="sm" tone="primary" onClick={() => propose(w.id, "drink", 1)} className="prism-merlot-btn px-4">
            Drink one<span className="sr-only">, {name}</span>
          </PressButton>
        ) : null}
        {canOpen ? (
          <PressButton size="sm" tone="primary" onClick={() => propose(w.id, "open", 1)} className="prism-merlot-btn px-4">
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
    <div className="flex min-h-[calc(100dvh-7.5rem)] min-w-0 flex-col justify-between gap-lg">
      <div className="flex min-w-0 flex-col gap-lg">
        {result ? null : (
          <div className="flex flex-col items-center gap-sm px-xs pt-sm text-center">
            <div aria-hidden="true" className="prism-orb h-16 w-16" />
            <div className="flex flex-col gap-1">
              <p className="font-serif text-[28px] leading-[1.15] tracking-tight text-ink">
                How can I help tonight?
              </p>
              <p className="text-body-sm text-ink-soft">
                {plural(wines.length, "wine")} and {plural(sealed, "sealed bottle")} on the list. Ask in plain words.
              </p>
            </div>
          </div>
        )}

        <div data-answer id={`${inputId}-answer`}>
          {result ? (
            <div key={turn} className="flex flex-col gap-sm">
              <p className="prism-glass-track self-end rounded-pill px-4 py-1.5 text-sm font-medium text-ink">
                {asked}
              </p>
              <div className="prism-card flex flex-col gap-xs rounded-[22px] p-md">
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="prism-orb-sm h-4 w-4 shrink-0" />
                  <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-grey">Terroir</span>
                </div>
                <p className="font-serif text-[22px] leading-snug text-ink">{result.lead}</p>
                {result.detail ? <p className="text-body-sm text-ink-soft">{result.detail}</p> : null}
              </div>
            </div>
          ) : null}
        </div>

        {result && shown.length > 0 ? (
          <ul key={`list-${turn}`} aria-label="Wines in this answer" className="grid grid-cols-[minmax(0,1fr)] gap-sm">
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
          <div className="prism-card flex flex-wrap items-center justify-between gap-sm rounded-[18px] px-md py-sm">
            {more > 0 ? <p className="text-body-sm text-grey">{plural(more, "more wine")} not shown.</p> : null}
            {next ? (
              <PressButton size="sm" onClick={() => go(next)} className="prism-glass-btn inline-flex items-center gap-2xs font-medium">
                {SCREEN_LABEL[next]}
                <ArrowRight size={15} aria-hidden="true" />
              </PressButton>
            ) : null}
          </div>
        ) : null}

        <section aria-labelledby={`${inputId}-ideas`} className="flex flex-col gap-sm">
          <div className="flex items-center gap-1.5">
            <Sparkles size={13} aria-hidden="true" className="text-grey" />
            <h2 id={`${inputId}-ideas`} className="text-[11px] font-semibold uppercase tracking-[0.14em] text-grey">
              {result ? "More to ask" : "Questions to try"}
            </h2>
          </div>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-xs">
            {ideas.map((idea) => {
              const current = idea === asked;
              return (
                <li key={idea}>
                  <button
                    type="button"
                    aria-current={current ? "true" : undefined}
                    onClick={() => run(idea)}
                    className={cn(
                      "focus-ring tour-bento tour-bento-lift flex min-h-11 w-full items-center justify-between gap-sm rounded-[18px] px-4 py-2.5 text-left text-sm font-medium text-ink transition-all",
                      current ? "prism-tab-active font-semibold" : "prism-glass-btn",
                    )}
                  >
                    <span>{idea}</span>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-pill",
                        current ? "prism-merlot-btn text-white" : "bg-surface-sunken text-ink-soft",
                      )}
                    >
                      <ArrowUp size={14} />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      </div>

      <form
        role="search"
        onSubmit={submit}
        className="sticky bottom-0 -mx-xs bg-gradient-to-t from-canvas via-canvas/95 to-transparent pt-md pb-xs"
      >
        <label htmlFor={inputId} className="sr-only">
          Ask about the wines
        </label>
        <div className="prism-card focus-ring flex items-center gap-xs rounded-pill p-1.5 pl-4">
          <input
            id={inputId}
            type="text"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-describedby={result ? `${inputId}-answer` : undefined}
            placeholder="A dish, a bin, a bottle..."
            autoComplete="off"
            enterKeyHint="search"
            className="min-h-11 w-full min-w-0 bg-transparent text-body text-ink outline-none placeholder:text-grey"
          />
          <PressButton
            type="submit"
            tone="primary"
            size="sm"
            disabled={!draft.trim()}
            className="prism-merlot-btn prism-icon-btn inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-pill p-0"
          >
            <ArrowUp size={18} aria-hidden="true" />
            <span className="sr-only">Ask</span>
          </PressButton>
        </div>
      </form>
    </div>
  );
}
