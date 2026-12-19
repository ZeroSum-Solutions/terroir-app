"use client";

import { useId, useRef, useState } from "react";
import { ArrowRight, Check, ChevronRight, Minus, Plus } from "lucide-react";
import { Field } from "@/components/field";
import { IconButton } from "@/components/icon-button";
import { StatusChip } from "@/components/status-chip";
import { PressButton } from "@/components/terroir-ui/press-button";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import { cn } from "@/lib/utils";
import { completeText } from "./change-log";
import type { CountEntries, CountEntry, CountPanelProps, TourWine } from "./types";

export const COUNT_REASONS = [
  "Breakage",
  "Unrecorded sale",
  "New delivery",
  "Moved between bins",
  "Counting error",
  "Unknown",
] as const;

const MAX_COUNT = 9999;
const WHOLE = /^\d{1,4}$/;

/**
 * The entry for a wine, or a fresh one. A typed draft is always kept, even when
 * the bin's stock has moved since (see `isStale`). A saved count only applies
 * while the bin still holds the counted figure.
 */
export function entryFor(wine: TourWine, entries: CountEntries): CountEntry {
  const entry = entries[wine.id];
  if (entry && (!entry.submitted || entry.value === wine.bottles)) return entry;
  return { expected: wine.bottles, value: wine.bottles, reason: "", submitted: false };
}

/** True when a draft was typed against a different sealed figure than the bin holds now. */
export function isStale(wine: TourWine, entries: CountEntries): boolean {
  const entry = entries[wine.id];
  return Boolean(entry && !entry.submitted && entry.expected !== wine.bottles);
}

export function isCounted(wine: TourWine, entries: CountEntries) {
  const entry = entryFor(wine, entries);
  return Boolean(entry.submitted) && entry.value === wine.bottles;
}

type Draft = { id: string; text: string };

export function CountPanel({ wines, propose, openWine, go, entries, setEntries, record }: CountPanelProps) {
  const [active, setActive] = useState(wines[0]?.id);
  const [draft, setDraft] = useState<Draft | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const reduced = useTerroirReducedMotion();
  const id = useId();
  const wine = wines.find((item) => item.id === active) ?? wines[0];

  if (!wine) {
    return (
      <section className="flex flex-col gap-sm" aria-labelledby={id}>
        <h1 id={id} className="font-serif text-heading text-ink">Cellar count</h1>
        <p className="text-body text-grey">There are no bins to count.</p>
      </section>
    );
  }

  const entry = entryFor(wine, entries);
  const done = isCounted(wine, entries);
  const finished = new Set(wines.filter((item) => isCounted(item, entries)).map((item) => item.id));
  const total = finished.size;
  const complete = total === wines.length;
  const percent = Math.round((100 * total) / wines.length);
  const index = wines.indexOf(wine);
  const rest = [...wines.slice(index + 1), ...wines.slice(0, index)];
  const next = rest.find((item) => !finished.has(item.id));

  // A local draft keeps text that is not yet a whole number (an empty field).
  // A valid draft must agree with the stored value, or the stored value wins.
  const own = draft && draft.id === wine.id ? draft.text : null;
  const text = own !== null && (!WHOLE.test(own) || Number(own) === entry.value) ? own : String(entry.value);
  const valid = WHOLE.test(text);
  // Step from what the field shows: an empty field counts from 0, never from a hidden stored value.
  const amount = valid ? Number(text) : 0;
  const canStep = valid || text === "";
  const stale = isStale(wine, entries);
  const expected = done ? entry.expected : wine.bottles;
  const difference = amount - expected;
  const variance = valid && difference !== 0;
  const blocked = !valid || (variance && !entry.reason);

  function jump(item: TourWine, keyboard: boolean) {
    setActive(item.id);
    setDraft(null);
    requestAnimationFrame(() => {
      if (keyboard) {
        input.current?.focus({ preventScroll: true });
        input.current?.select();
      }
      const card = editor.current;
      if (card && card.getBoundingClientRect().top < 0) {
        card.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
      }
    });
  }

  function startNewCount() {
    // A new count changes no stock, so it writes nothing to the change log.
    setEntries({});
    setDraft(null);
    setActive(wines[0].id);
  }

  function change(value: string) {
    setDraft({ id: wine.id, text: value });
    if (!WHOLE.test(value)) return;
    const n = Number(value);
    // Typing a counted bin's own figure back changes nothing, so it stays counted.
    if (done && n === entry.value) return;
    const sameSide = Math.sign(n - wine.bottles) === Math.sign(difference);
    setEntries((prev) => ({
      ...prev,
      [wine.id]: {
        expected: wine.bottles,
        value: n,
        reason: !done && sameSide ? entry.reason : "",
        submitted: false,
      },
    }));
  }

  function step(delta: number) {
    if (!canStep) return;
    change(String(Math.min(MAX_COUNT, Math.max(0, amount + delta))));
  }

  function chooseReason(reason: string) {
    setEntries((prev) => ({ ...prev, [wine.id]: { ...entry, reason } }));
  }

  function submit(keyboard: boolean) {
    if (blocked) return;
    if (!done) {
      if (variance) {
        propose(wine.id, "count", amount);
        return;
      }
      setEntries((prev) => ({ ...prev, [wine.id]: { ...entry, expected: wine.bottles, submitted: true } }));
      // Counting the last bin finishes the count: that is the one change this path confirms.
      if (total + 1 === wines.length) record(completeText(wines.length));
    }
    if (next) jump(next, keyboard);
  }

  const result = variance
      ? `${done ? "Counted, " : ""}${Math.abs(difference)} ${difference < 0 ? "short" : "extra"}`
      : done
        ? "Counted"
        : "Matches stock";
  const tone = !valid || variance ? "attention" : done ? "neutral" : "optimal";
  const primary = done
    ? `Next bin, ${next?.bin ?? ""}`
    : variance
      ? "Review count"
      : next
        ? "Count and next"
        : "Finish count";

  return (
    <section className="flex flex-col gap-lg" aria-labelledby={id}>
      <header className="flex flex-col gap-sm">
        <h1 id={id} className="font-serif text-heading text-ink">Cellar count</h1>
        <div className="flex items-baseline justify-between gap-sm">
          <strong id={`${id}-progress`} className="text-body font-medium text-ink">
            {complete ? "Count complete" : `${total} of ${wines.length} bins counted`}
          </strong>
          <span className="tabular text-ledger text-grey">{percent}%</span>
        </div>
        <div
          role="progressbar"
          aria-labelledby={`${id}-progress`}
          aria-valuemin={0}
          aria-valuemax={wines.length}
          aria-valuenow={total}
          aria-valuetext={`${total} of ${wines.length} bins counted`}
          className="h-1 overflow-hidden rounded-pill bg-rule"
        >
          <div className="h-full rounded-pill bg-primary" style={{ width: `${percent}%` }} />
        </div>
      </header>

      {complete ? (
        <div className="flex min-w-0 flex-col gap-md">
          <ul aria-label="Counted bins" className="card-surface flex min-w-0 flex-col divide-y divide-rule rounded-card">
            {wines.map((item) => {
              const counted = entryFor(item, entries).value;
              return (
                <li key={item.id} data-counted-row={item.id} className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-md gap-y-3xs p-md">
                  <span className="min-w-0 flex-1 basis-40">
                    <span className="block font-mono text-caption uppercase tracking-[0.18em] text-grey">Bin {item.bin}</span>
                    <span className="block text-body text-ink">{item.name} {item.vintage}</span>
                  </span>
                  <span className="tabular text-body font-medium text-ink">Counted {counted}</span>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap justify-end gap-xs">
            <PressButton onClick={startNewCount}>Start a new count</PressButton>
            <PressButton tone="primary" onClick={() => go("cellar")} className="inline-flex items-center gap-xs">
              View cellar
              <ArrowRight size={18} aria-hidden="true" />
            </PressButton>
          </div>
        </div>
      ) : (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-lg lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div ref={editor} className="card-surface flex min-w-0 flex-col gap-md rounded-card p-md">
          <div className="flex items-start gap-md">
            <div className="flex min-w-0 flex-col gap-2xs">
              <p className="font-mono text-caption uppercase tracking-[0.18em] text-grey">Bin {wine.bin}</p>
              <span id={`${id}-bin`} className="sr-only">Bin {wine.bin}, {wine.name} {wine.vintage}.</span>
              <h2 className="font-serif text-subheading text-ink">
                {wine.name} {wine.vintage}
              </h2>
              <p className="text-body-sm text-grey">
                {wine.producer} · {wine.region}
              </p>
              <button
                type="button"
                onClick={() => openWine(wine.id)}
                className="focus-ring -ml-xs inline-flex min-h-11 items-center gap-2xs self-start rounded-md px-xs text-control text-ink underline-offset-4 hover:underline"
              >
                Wine details <ChevronRight size={17} aria-hidden="true" />
              </button>
            </div>
          </div>

          <Field
            id={`${id}-quantity`}
            label="Sealed bottles"
            description={`Expected ${expected}`}
          >
            {(a11y) => (
              <div className="mt-xs flex items-center gap-xs">
                <IconButton
                  label="Remove one bottle"
                  disabled={!canStep || amount <= 0}
                  onClick={() => step(-1)}
                  className="focus-ring rounded-pill border border-edge bg-surface text-ink hover:bg-surface-raised disabled:cursor-not-allowed disabled:text-ink-disabled"
                >
                  <Minus size={18} aria-hidden="true" />
                </IconButton>
                <input
                  {...a11y}
                  ref={input}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={text}
                  aria-invalid={valid ? undefined : true}
                  aria-describedby={[`${id}-bin`, a11y["aria-describedby"], valid ? null : `${id}-quantity-error`, stale ? `${id}-stale` : null]
                    .filter(Boolean).join(" ")}
                  enterKeyHint={next && !variance ? "next" : "done"}
                  aria-keyshortcuts="ArrowUp ArrowDown Enter"
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => change(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                      event.preventDefault();
                      step(event.key === "ArrowUp" ? 1 : -1);
                    } else if (event.key === "Enter" && !event.repeat) {
                      event.preventDefault();
                      submit(true);
                    }
                  }}
                  className="focus-ring tabular min-h-11 w-24 rounded-md border border-edge bg-surface px-sm text-center text-body-lg text-ink aria-invalid:border-risk-ink"
                />
                <IconButton
                  label="Add one bottle"
                  disabled={!canStep || amount >= MAX_COUNT}
                  onClick={() => step(1)}
                  className="focus-ring rounded-pill border border-edge bg-surface text-ink hover:bg-surface-raised disabled:cursor-not-allowed disabled:text-ink-disabled"
                >
                  <Plus size={18} aria-hidden="true" />
                </IconButton>
              </div>
            )}
          </Field>

          {valid ? null : (
            <p id={`${id}-quantity-error`} className="text-ledger text-risk-ink">Enter a whole number from 0 to 9,999.</p>
          )}
          {stale ? (
            <p id={`${id}-stale`} className="text-body-sm text-risk-ink">
              Stock changed to {wine.bottles} since you typed. Check your count.
            </p>
          ) : null}

          <div id={`${id}-result`} className="flex flex-wrap items-center gap-xs text-body-sm text-ink-soft">
            <StatusChip tone={tone}>
              {done && !variance ? <Check size={12} aria-hidden="true" /> : null}
              {valid ? result : "Not a count"}
            </StatusChip>
            {valid && wine.remaining > 0 ? <span>Excludes {wine.remaining} ml open</span> : null}
          </div>

          {variance ? (
            <Field
              id={`${id}-reason`}
              label="Reason for this count"
              description="Required when the count differs from stock."
              required
            >
              {(a11y) => (
                <select
                  {...a11y}
                  required
                  disabled={done}
                  value={entry.reason}
                  onChange={(event) => chooseReason(event.target.value)}
                  className="focus-ring mt-xs min-h-11 w-full rounded-md border border-edge bg-surface px-sm text-body text-ink disabled:text-ink-disabled"
                >
                  <option value="">Select a reason</option>
                  {COUNT_REASONS.map((reason) => (
                    <option key={reason}>{reason}</option>
                  ))}
                </select>
              )}
            </Field>
          ) : null}

          <div className="flex flex-wrap justify-end gap-xs">
            {!done && rest.length > 0 ? (
              <PressButton onClick={(event) => jump(next ?? rest[0], event.detail === 0)}>Skip</PressButton>
            ) : null}
            <PressButton
              tone="primary"
              disabled={blocked}
              onClick={(event) => submit(event.detail === 0)}
              className="inline-flex items-center gap-xs"
            >
              {primary}
              <ArrowRight size={18} aria-hidden="true" />
            </PressButton>
          </div>
        </div>

        <section className="flex min-w-0 flex-col gap-sm" aria-labelledby={`${id}-bins`}>
          <div className="flex items-baseline justify-between gap-sm">
            <h2 id={`${id}-bins`} className="font-serif text-heading-sm text-ink">Jump to bin</h2>
            <span className="text-ledger text-grey">{wines.length - total} left</span>
          </div>
          <ul className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-xs sm:grid-cols-[repeat(5,minmax(0,1fr))] lg:grid-cols-[repeat(3,minmax(0,1fr))]">
            {wines.map((item) => {
              const checked = finished.has(item.id);
              const current = item.id === wine.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={current || undefined}
                    aria-label={`Bin ${item.bin}, ${item.name} ${item.vintage}${checked ? ", counted" : ""}`}
                    data-done={checked}
                    onClick={(event) => jump(item, event.detail === 0)}
                    className={cn(
                      "focus-ring flex min-h-11 w-full items-center justify-center gap-2xs rounded-md border font-mono text-ledger",
                      current ? "border-primary bg-surface-raised text-ink" : "border-rule bg-surface text-ink-soft hover:bg-surface-raised",
                      checked && !current && "bg-surface-sunken",
                    )}
                  >
                    {checked ? <Check size={16} aria-hidden="true" /> : null}
                    {item.bin}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="flex flex-wrap items-center gap-2xs text-caption text-grey">
            <kbd className="rounded-sm border border-rule px-2xs font-mono">↑</kbd>
            <kbd className="rounded-sm border border-rule px-2xs font-mono">↓</kbd>
            <span className="mr-sm">Adjust count</span>
            <kbd className="rounded-sm border border-rule px-2xs font-mono">Enter</kbd>
            <span>{done ? "Next bin" : variance ? "Review" : "Count"}</span>
          </p>
        </section>
      </div>
      )}
    </section>
  );
}
