import type { CollectorBottle, DemoState } from "@/lens/core/types";

/** The meal chips, in the order they show. */
export const MEALS = ["Roast chicken", "Fish", "Pasta", "Steak", "Celebration"] as const;
export type Meal = (typeof MEALS)[number];

/** Style tags that suit each meal, and how the meal reads inside a sentence. */
const MEAL_RULES: Record<Meal, { styles: string[]; phrase: string }> = {
  "Roast chicken": { styles: ["light", "rich"], phrase: "roast chicken" },
  Fish: { styles: ["crisp", "white"], phrase: "fish" },
  Pasta: { styles: ["light", "red"], phrase: "pasta" },
  Steak: { styles: ["bold", "savoury", "red"], phrase: "steak" },
  Celebration: { styles: ["sparkling", "crisp"], phrase: "a celebration" },
};

export const PICK_RULE_WHY = "The pick matches the bottle's style to the meal and prefers a bottle in its window that closes soonest. A bottle that is no longer in the cellar is never picked.";

type DrinkingWindow = CollectorBottle["window"];
export type WindowStatus = "ready" | "past" | "not_yet" | "unknown";

const known = (window: DrinkingWindow | null | undefined): window is DrinkingWindow =>
  Boolean(window) && Number.isInteger(window?.from) && Number.isInteger(window?.to) && window!.from <= window!.to;

export function windowStatus(window: DrinkingWindow | null | undefined, year: number): WindowStatus {
  if (!known(window)) return "unknown";
  if (window.to < year) return "past";
  return window.from > year ? "not_yet" : "ready";
}

/** The year a source was written: "2025-09" reads as 2025. */
export const sourceYear = (sourceDate: string) => /^\d{4}/.exec(sourceDate)?.[0] ?? sourceDate;

/** The parts of a window line, so a screen can set the years as figures. Null when the window is unknown. */
export function windowParts(window: DrinkingWindow | null | undefined) {
  if (!known(window)) return null;
  return { from: window.from, to: window.to, source: window.source, year: sourceYear(window.sourceDate) };
}

/** "2022 to 2027 · Producer note, 2025", or "Window unknown". */
export function windowText(window: DrinkingWindow | null | undefined): string {
  const parts = windowParts(window);
  return parts ? `${parts.from} to ${parts.to} · ${parts.source}, ${parts.year}` : "Window unknown";
}

export type MealPick = { bottle: CollectorBottle; alternative: CollectorBottle | null; reason: string };

export function reasonFor(bottle: CollectorBottle, meal: Meal | null, year: number): string {
  const lead = bottle.window.to === year ? "In the last year of its window" : "In its window";
  if (!meal) return `${lead} and closing soonest.`;
  const fits = bottle.styles.some((style) => MEAL_RULES[meal].styles.includes(style));
  return fits ? `${lead} and a match for ${MEAL_RULES[meal].phrase}.` : `${lead}. Nothing in the cellar matches ${MEAL_RULES[meal].phrase}.`;
}

/**
 * Plain rule: only bottles still in the cellar and inside their window; the best style
 * match for the meal first, then the window that closes soonest. The alternative is
 * a different wine, a style match when one exists.
 */
export function pickForMeal(state: DemoState, meal: Meal | null, year: number): MealPick | null {
  const styles = meal ? MEAL_RULES[meal].styles : [];
  // One row is one bottle, so a served bottle (quantity zero) is simply not in the list.
  const ranked = state.collector.bottles
    .filter((bottle) => windowStatus(bottle.window, year) === "ready")
    .map((bottle) => ({ bottle, fit: bottle.styles.filter((style) => styles.includes(style)).length }))
    .sort((a, b) => b.fit - a.fit || a.bottle.window.to - b.bottle.window.to || a.bottle.bottleId.localeCompare(b.bottle.bottleId));
  const first = ranked[0];
  if (!first) return null;
  const others = ranked.filter((row) => row.bottle.wineId !== first.bottle.wineId);
  const alternative = (others.find((row) => row.fit > 0) ?? (first.fit > 0 ? undefined : others[0]))?.bottle ?? null;
  return { bottle: first.bottle, alternative, reason: reasonFor(first.bottle, meal, year) };
}
