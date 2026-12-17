import { WINES } from "./fixtures";

/** The colour family of a wine, used only to pick a photograph. */
export type WineStyle = "red" | "white" | "rose" | "sparkling";

/** Sample wines by id. A wine not listed here has no known style and shows a neutral glass. */
const STYLE_BY_WINE: Readonly<Record<string, WineStyle>> = {
  [WINES.chardonnay.wineId]: "white",
  [WINES.pinot.wineId]: "red",
  [WINES.brut.wineId]: "sparkling",
  [WINES.syrah.wineId]: "red",
  [WINES.grenache.wineId]: "red",
  [WINES.riesling.wineId]: "white",
  [WINES.rose.wineId]: "rose",
  [WINES.cabernet.wineId]: "red",
};

export function wineStyleOf(wineId: string | null | undefined): WineStyle | null {
  return wineId ? STYLE_BY_WINE[wineId] ?? null : null;
}
