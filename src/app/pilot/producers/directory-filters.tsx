"use client";

import { useEffect, useRef, type RefObject } from "react";

import type { ProducerCard } from "@/domains/pilot/producers/port";
import { cn } from "@/lib/utils";
import { countryName } from "./producer-words";

export type CountryChoice = { code: string; label: string; count: number };

/** Filters loaded producer cards by optional country code and team presence. */
export function filterProducers(
  rows: readonly ProducerCard[],
  country: string,
  claimedOnly: boolean,
): ProducerCard[] {
  if (!country && !claimedOnly) return [...rows];
  return rows.filter((card) => {
    if (claimedOnly && !card.claimed) return false;
    if (country && card.country !== country) return false;
    return true;
  });
}

/** Distinct countries present in loaded rows, sorted alphabetically by display name. */
export function countryChoices(rows: readonly ProducerCard[], selected: string): CountryChoice[] {
  const counts = new Map<string, number>();
  for (const card of rows) counts.set(card.country, (counts.get(card.country) ?? 0) + 1);
  if (selected && !counts.has(selected)) counts.set(selected, 0);
  return [...counts.entries()]
    .map(([code, count]) => ({ code, label: countryName(code), count }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

type Props = {
  rows: readonly ProducerCard[];
  country: string;
  onCountry: (code: string) => void;
  claimedOnly: boolean;
  onClaimedOnly: (next: boolean) => void;
  fallbackFocus: RefObject<HTMLElement | null>;
};

const chip = (active: boolean) => cn(
  "inline-flex min-h-11 items-center rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse"
    : "border-edge bg-surface text-ink hover:border-ink",
);

/** Country and team-status quick filters for loaded producer directory rows. */
export function DirectoryFilters({ rows, country, onCountry, claimedOnly, onClaimedOnly, fallbackFocus }: Props) {
  // Count each facet within the other active filter so chips advertise exact result counts.
  const rowsForTeam = country ? rows.filter((card) => card.country === country) : rows;
  const rowsForCountries = claimedOnly ? rows.filter((card) => card.claimed) : rows;
  const claimedCount = rowsForTeam.filter((card) => card.claimed).length;
  const countries = countryChoices(rowsForCountries, country);
  const showCountries = countries.length > 1 || country !== "";
  const showTeam = claimedCount > 0 || claimedOnly;

  const restoreFocus = useRef(false);
  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    if (document.activeElement === null || document.activeElement === document.body) {
      fallbackFocus.current?.focus();
    }
  }, [showCountries, showTeam, country, claimedOnly, fallbackFocus]);

  if (!showCountries && !showTeam) return null;

  function toggleTeam() {
    const next = !claimedOnly;
    if (!next && claimedCount === 0) restoreFocus.current = true;
    onClaimedOnly(next);
  }

  function pickCountry(next: string) {
    if (next === "" && countryChoices(rowsForCountries, "").length <= 1) restoreFocus.current = true;
    onCountry(next);
  }

  return (
    <div role="group" aria-label="Filter producers" className="flex flex-wrap gap-xs">
      {showTeam ? (
        <button
          type="button"
          aria-pressed={claimedOnly}
          onClick={toggleTeam}
          className={chip(claimedOnly)}
        >
          With team ({claimedCount})
        </button>
      ) : null}
      {showCountries ? (
        <>
          <button
            type="button"
            aria-pressed={country === ""}
            onClick={() => pickCountry("")}
            className={chip(country === "")}
          >
            All countries
          </button>
          {countries.map((item) => (
            <button
              key={item.code}
              type="button"
              aria-pressed={country === item.code}
              onClick={() => pickCountry(country === item.code ? "" : item.code)}
              className={chip(country === item.code)}
            >
              {item.label} ({item.count})
            </button>
          ))}
        </>
      ) : null}
    </div>
  );
}
