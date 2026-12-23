import type { TourColour, TourWine } from "../sample/types";

/** Pure reads behind the Red Field screens. Nothing here changes stock. */
export type RedScreen = "cellar" | "open" | "racks" | "pour";
export const RED_SCREENS: readonly RedScreen[] = ["cellar", "open", "racks", "pour"];
export function redScreen(value: unknown): RedScreen {
  return RED_SCREENS.find((screen) => screen === value) ?? "cellar";
}

export type WindowState = "young" | "ready" | "past";
export function stateAt(wine: Pick<TourWine, "from" | "until">, year: number): WindowState {
  return year < wine.from ? "young" : year > wine.until ? "past" : "ready";
}

/** The years the control covers: two either side of the window, always reaching this year. */
export function yearRange(wine: Pick<TourWine, "from" | "until">, currentYear: number) {
  return { start: Math.min(wine.from - 2, currentYear), end: Math.max(wine.until + 2, currentYear) };
}

/** How far the red has come down: it fills as the wine ripens and is full once the window opens. */
export function ripeness(wine: Pick<TourWine, "from" | "until">, year: number, start: number): number {
  if (year >= wine.from) return 1;
  return Math.max(0, (year - start) / (wine.from - start));
}

export function windowWords(wine: TourWine, year: number): { title: string; text: string } {
  const span = wine.from === wine.until ? `in ${wine.from}` : `from ${wine.from} to ${wine.until}`;
  switch (stateAt(wine, year)) {
    case "young": return { title: "Too young", text: `Leave it on its side until ${wine.from}.` };
    case "ready": return { title: "Open it now", text: `At its best ${span}.` };
    case "past": return { title: "Past its best", text: `The window closed after ${wine.until}. Taste it before you serve it.` };
  }
}

/** In stock, soonest to close first; wines past their window come after those still in it, young ones last. */
export function openingOrder(wines: TourWine[], currentYear: number): TourWine[] {
  const rank: Record<WindowState, number> = { ready: 0, past: 1, young: 2 };
  return wines.filter((wine) => wine.bottles > 0).sort((a, b) =>
    rank[stateAt(a, currentYear)] - rank[stateAt(b, currentYear)] || a.until - b.until || a.id.localeCompare(b.id));
}

export const COLOURS: readonly { id: TourColour; label: string }[] = [
  { id: "red", label: "Red" }, { id: "white", label: "White" },
  { id: "sparkling", label: "Sparkling" }, { id: "rose", label: "Rosé" },
];

export const sum = (wines: TourWine[], of: (wine: TourWine) => number) => wines.reduce((total, wine) => total + of(wine), 0);
export const bottles = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "bottle" : "bottles"}`;
