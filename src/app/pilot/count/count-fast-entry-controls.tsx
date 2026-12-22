"use client";
import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import {
  BOTTLE_PRESETS, SEALED_STEPS, parseWholeCount, partialBottleMl, recentEntryValue, stepBottleTenths, stepSealedCount,
  type RecentCountEntry,
} from "./count-fast-entry";

const ROW = "mt-xs flex flex-wrap gap-xs";
const CHIP = "px-sm";

function packages(count: number): string {
  return Math.abs(count) === 1 ? "sealed bottle" : "sealed bottles";
}

/**
 * Tap targets that write one whole value through `onValue`, the same path as typing.
 * They never submit the form and never touch the review mark.
 */
export function CountFastEntryControls({ kind, max, value, subject, disabled, onValue }: {
  kind: "bottle" | "lot"; max: number; value: string; subject: string; disabled: boolean; onValue: (value: string) => void;
}) {
  const current = parseWholeCount(value);
  const atZero = current === 0;
  const atMax = current !== null && current >= max;
  if (kind === "lot") {
    return <div role="group" aria-label={`Quick sealed bottle entry for ${subject}`} className={ROW}>
      {SEALED_STEPS.map(delta => {
        const text = delta < 0 ? `${delta}` : `+${delta}`;
        return <PressButton key={delta} type="button" className={CHIP} disabled={disabled || (delta < 0 ? atZero : atMax)}
          aria-label={`${text} ${packages(delta)} for ${subject}`} onClick={() => onValue(stepSealedCount(value, delta, max))}>{text}</PressButton>;
      })}
      <PressButton type="button" className={CHIP} disabled={disabled} aria-label={`Set 0 sealed bottles for ${subject}`}
        onClick={() => onValue("0")}>Set 0</PressButton>
    </div>;
  }
  return <div role="group" aria-label={`Quick ml entry for ${subject}`}>
    <div className={ROW}>
      {BOTTLE_PRESETS.map(preset => {
        const ml = partialBottleMl(preset.numerator, preset.denominator, max);
        const text = `${preset.label} · ${ml} ml`;
        return <PressButton key={preset.label} type="button" className={CHIP} disabled={disabled}
          aria-label={`${text} for ${subject}`} onClick={() => onValue(ml)}>{text}</PressButton>;
      })}
    </div>
    <div className={ROW}>
      <PressButton type="button" className={CHIP} disabled={disabled || atZero} aria-label={`-1/10 bottle for ${subject}`}
        onClick={() => onValue(stepBottleTenths(value, -1, max))}>-1/10</PressButton>
      <PressButton type="button" className={CHIP} disabled={disabled || atMax} aria-label={`+1/10 bottle for ${subject}`}
        onClick={() => onValue(stepBottleTenths(value, 1, max))}>+1/10</PressButton>
    </div>
  </div>;
}

function focusCountInput(key: string): boolean {
  const target = [...document.querySelectorAll<HTMLInputElement>("input[data-count-key]")].find(input => input.dataset.countKey === key);
  if (!target || target.disabled) return false;
  target.focus();
  return document.activeElement === target;
}

/** The last edited lines of this cutoff. A chip moves focus to that line's input. */
export function CountRecentStrip({ entries, visibleKeys, disabled = false }: {
  entries: readonly RecentCountEntry[]; visibleKeys?: ReadonlySet<string>; disabled?: boolean;
}) {
  const [hidden, setHidden] = useState<string | null>(null);
  if (entries.length === 0) return null;
  const showHiddenNotice = hidden !== null && entries.some(entry => entry.key === hidden) && (!visibleKeys || !visibleKeys.has(hidden));
  return <nav aria-label="Recently entered counts" className="mt-md rounded-card border border-edge p-md">
    <p className="text-control text-ink-soft">Recently entered · tap one to go back to that line</p>
    <ul className={ROW}>
      {entries.map(entry => <li key={entry.key} className="min-w-0 max-w-full">
        <PressButton type="button" disabled={disabled} className={`${CHIP} max-w-full truncate`}
          aria-label={`Go to ${entry.wine} at ${entry.place}${entry.tail ? `, ref ${entry.tail}` : ""}, entered ${recentEntryValue(entry)}`}
          onClick={() => setHidden(focusCountInput(entry.key) ? null : entry.key)}>{entry.wine} · {recentEntryValue(entry)}</PressButton>
      </li>)}
    </ul>
    {showHiddenNotice
      ? <p role="status" className="mt-xs text-control text-ink-soft">That line is hidden by the current filters. Change the filters to show it.</p> : null}
  </nav>;
}
