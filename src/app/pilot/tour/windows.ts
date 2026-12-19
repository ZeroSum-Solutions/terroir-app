import type { TourWine } from "./types";

export type Lens = "window" | "region" | "grape";
export type Measure = "bottles" | "value";
export type Group = {
  key: string;
  label: string;
  hint: string;
  wines: TourWine[];
  bottles: number;
  value: number;
  /** Wines in the group that are past their window and still have sealed stock. */
  past: number;
  /** Amount drinkable in each year of the model's year range. */
  cells: number[];
};

export const LENSES: { id: Lens; label: string }[] = [
  { id: "window", label: "Window" },
  { id: "region", label: "Region" },
  { id: "grape", label: "Grape" },
];

const WINDOW_ORDER = ["past", "last", "open", "wait"] as const;
type WindowKey = (typeof WINDOW_ORDER)[number];

function windowCopy(key: WindowKey, currentYear: number): { label: string; hint: string } {
  switch (key) {
    case "past":
      return { label: "Past the window", hint: `Closed before ${currentYear}` };
    case "last":
      return { label: "Last call", hint: `Closes by ${currentYear + 1}` };
    case "open":
      return { label: "In the window", hint: `Open beyond ${currentYear + 1}` };
    case "wait":
      return { label: "Still waiting", hint: `Opens after ${currentYear}` };
  }
}

export const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function pct(part: number, whole: number) {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

function windowKey(w: TourWine, currentYear: number): WindowKey {
  if (w.until < currentYear) return "past";
  if (w.from > currentYear) return "wait";
  return w.until <= currentYear + 1 ? "last" : "open";
}

export function windowState(w: TourWine, currentYear: number) {
  if (w.until < currentYear) return `Past since ${w.until + 1}`;
  if (w.from > currentYear) return `Opens ${w.from}`;
  if (w.until === currentYear) return "Closes this year";
  return `Open to ${w.until}`;
}

/** Collectors value stock at cost; venues value it at list price. */
function unitOf(w: TourWine, collector: boolean) {
  return collector ? w.cost : w.price;
}

export function insightsModel(
  wines: TourWine[],
  lens: Lens,
  measure: Measure,
  collector: boolean,
  currentYear: number,
) {
  const unit = (w: TourWine) => unitOf(w, collector);
  const amount = (w: TourWine) => (measure === "bottles" ? w.bottles : w.bottles * unit(w));
  const firstUntil = wines.reduce((m, w) => Math.min(m, w.until), currentYear);
  const firstFrom = wines.reduce((m, w) => Math.min(m, w.from), currentYear);
  const start = Math.max(firstFrom, firstUntil - 2);
  const end = wines.reduce((m, w) => Math.max(m, w.until), currentYear);
  const years = Array.from({ length: end - start + 1 }, (_, i) => start + i);

  const buckets = new Map<string, TourWine[]>();
  for (const w of wines) {
    const key = lens === "window" ? windowKey(w, currentYear) : lens === "region" ? w.region : w.grape;
    buckets.set(key, [...(buckets.get(key) ?? []), w]);
  }

  const groups: Group[] = [...buckets.entries()].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => a.until - b.until || a.id.localeCompare(b.id));
    const countries = [...new Set(list.map((w) => w.country))].join(", ");
    const copy = lens === "window" ? windowCopy(key as WindowKey, currentYear) : null;
    return {
      key,
      label: copy ? copy.label : key,
      hint: copy ? copy.hint : lens === "region" ? countries : plural(list.length, "wine"),
      wines: sorted,
      bottles: list.reduce((s, w) => s + w.bottles, 0),
      value: list.reduce((s, w) => s + w.bottles * unit(w), 0),
      past: list.filter((w) => w.until < currentYear && w.bottles > 0).length,
      cells: years.map((y) =>
        list.reduce((s, w) => (w.from <= y && y <= w.until ? s + amount(w) : s), 0),
      ),
    };
  });

  if (lens === "window") {
    const rank = (g: Group) => WINDOW_ORDER.indexOf(g.key as WindowKey);
    groups.sort((a, b) => rank(a) - rank(b));
  } else {
    const size = (g: Group) => (measure === "bottles" ? g.bottles : g.value);
    groups.sort((a, b) => size(b) - size(a) || a.label.localeCompare(b.label));
  }

  const peak = groups.reduce((m, g) => Math.max(m, ...g.cells), 0);
  const bottles = wines.reduce((s, w) => s + w.bottles, 0);
  const value = wines.reduce((s, w) => s + w.bottles * unit(w), 0);
  const ready = wines.reduce(
    (s, w) => (w.from <= currentYear && currentYear <= w.until ? s + w.bottles : s),
    0,
  );
  const past = wines.filter((w) => w.until < currentYear);
  const pastBottles = past.reduce((s, w) => s + w.bottles, 0);
  const pastValue = past.reduce((s, w) => s + w.bottles * unit(w), 0);
  const closing = wines.reduce(
    (s, w) =>
      w.from <= currentYear && w.until >= currentYear && w.until <= currentYear + 1 ? s + w.bottles : s,
    0,
  );
  return { years, start, groups, peak, bottles, value, ready, pastBottles, pastValue, closing };
}
