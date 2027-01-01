"use client";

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
};

const chip = (active: boolean) => cn(
  "inline-flex min-h-11 items-center rounded-pill border px-md text-body-sm font-medium transition-colors focus-ring",
  active
    ? "border-ink bg-ink text-on-inverse"
    : "border-edge bg-surface text-ink hover:border-ink",
);

/** Country and team-status quick filters for loaded producer directory rows. */
export function DirectoryFilters({ rows, country, onCountry, claimedOnly, onClaimedOnly }: Props) {
  const countries = countryChoices(rows, country);
  const claimedCount = rows.filter((card) => card.claimed).length;
  const showCountries = countries.length > 1 || country !== "";
  const showTeam = claimedCount > 0 || claimedOnly;
  if (!showCountries && !showTeam) return null;

  return (
    <div role="group" aria-label="Filter producers" className="flex flex-wrap gap-xs">
      {showTeam ? (
        <button
          type="button"
          aria-pressed={claimedOnly}
          onClick={() => onClaimedOnly(!claimedOnly)}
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
            onClick={() => onCountry("")}
            className={chip(country === "")}
          >
            All countries
          </button>
          {countries.map((item) => (
            <button
              key={item.code}
              type="button"
              aria-pressed={country === item.code}
              onClick={() => onCountry(country === item.code ? "" : item.code)}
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
