"use client";

import { X } from "lucide-react";
import { useEffect, useRef, type RefObject } from "react";

import { WINE_STYLES, type WineStyle } from "@/domains/pilot/wines/port";
import { ASKED_KEYS, findAddress, type Asked, type AskedKey } from "./find-address";

const ORDER_LABELS: Record<string, string> = {
  oldest: "Oldest vintage first",
  newest: "Newest vintage first",
};

type Chip = { key: AskedKey; label: string };

function chipFor(key: AskedKey, value: string): Chip {
  switch (key) {
    case "text":
      return { key, label: `Search: “${value}”` };
    case "style":
      return { key, label: `Style: ${WINE_STYLES[value as WineStyle] ?? value}` };
    case "country":
      return { key, label: `Country: ${value}` };
    case "region":
      return { key, label: `Region: ${value}` };
    case "grape":
      return { key, label: `Grape: ${value}` };
    case "fromYear":
      return { key, label: `From ${value}` };
    case "toYear":
      return { key, label: `To ${value}` };
    case "order":
      return { key, label: `Order: ${ORDER_LABELS[value] ?? value}` };
  }
}

type Props = {
  asked: Asked;
  fallbackFocus: RefObject<HTMLElement | null>;
  onRemove: (next: Asked, removed: readonly AskedKey[]) => void;
};

/** Removable summary chips for the currently applied wine search and browse filters. */
export function ActiveFilters({ asked, fallbackFocus, onRemove }: Props) {
  const address = findAddress(asked);
  const chips = ASKED_KEYS.flatMap((key) => {
    const value = asked[key];
    return value ? [chipFor(key, value)] : [];
  });

  // Tracks rapid clicks before navigation settles so removing two chips in a row keeps both removals.
  const pending = useRef<{ base: string; next: Asked } | null>(null);
  const focusAfter = useRef<{ base: string; target: number | "fallback" } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (pending.current && pending.current.base !== address) pending.current = null;
    if (!focusAfter.current || focusAfter.current.base === address) return;
    const { target } = focusAfter.current;
    focusAfter.current = null;
    if (target === "fallback" || chips.length === 0) {
      fallbackFocus.current?.focus();
      return;
    }
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-chip]");
    const nextButton = buttons?.[Math.min(target, buttons.length - 1)];
    (nextButton ?? fallbackFocus.current)?.focus();
  }, [address, chips.length, fallbackFocus]);

  if (chips.length === 0) return null;

  function remove(key: AskedKey, index: number) {
    const source = pending.current?.base === address ? pending.current.next : asked;
    const next: Asked = { ...source };
    const removed: AskedKey[] = [key];
    delete next[key];
    // Regions belong to a single country, so clearing country clears its region too.
    if (key === "country") {
      delete next.region;
      removed.push("region");
    }
    pending.current = { base: address, next };
    focusAfter.current = { base: address, target: Object.keys(next).length === 0 ? "fallback" : index };
    onRemove(next, removed);
  }

  function clearAll() {
    const removed = ASKED_KEYS.filter((key) => asked[key] !== undefined);
    pending.current = { base: address, next: {} };
    focusAfter.current = { base: address, target: "fallback" };
    onRemove({}, removed);
  }

  return (
    <div ref={listRef} role="region" aria-label="Active filters" className="flex flex-wrap items-center gap-xs">
      {chips.map((chip, index) => (
        <button
          key={chip.key}
          type="button"
          data-chip={chip.key}
          aria-label={`Remove ${chip.label}`}
          onClick={() => remove(chip.key, index)}
          className="inline-flex min-h-11 items-center gap-xs rounded-pill border border-edge bg-surface-raised px-sm text-body-sm font-medium text-ink transition-colors hover:border-ink focus-ring"
        >
          <span>{chip.label}</span>
          <X size={16} strokeWidth={2} aria-hidden="true" className="shrink-0 text-ink-soft" />
        </button>
      ))}
      {chips.length > 1 ? (
        <button
          type="button"
          onClick={clearAll}
          className="min-h-11 rounded-pill px-sm text-body-sm font-medium text-ink-soft underline underline-offset-4 transition-colors hover:text-ink focus-ring"
        >
          Clear all
        </button>
      ) : null}
    </div>
  );
}
