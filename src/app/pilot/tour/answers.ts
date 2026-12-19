import type { TourRole, TourScreen, TourWine } from "./types";
import { pct, plural, usd } from "./windows";

/**
 * Deterministic question answering for the sample cellar tour. Questions are
 * matched with plain keyword rules against the in-memory list: nothing is
 * sent over the network and no model is called. Staff never see cost or margin.
 */

export const LIMIT = 4;

const ROUTES: Record<TourRole, TourScreen[]> = {
  collector: ["cellar", "atlas", "insights"],
  owner: ["overview", "insights", "cellar", "service", "count"],
  manager: ["count", "cellar", "service", "insights"],
  staff: ["service", "cellar"],
};

export const SCREEN_LABEL: Record<TourScreen, string> = {
  cellar: "Open the cellar",
  atlas: "Open the atlas",
  insights: "Open insights",
  service: "Open service",
  count: "Open the count",
  overview: "Open the overview",
};

const STOP = new Set([
  "the", "and", "for", "with", "what", "whats", "which", "where", "when", "how", "many", "much",
  "are", "is", "our", "you", "have", "has", "does", "can", "should", "would", "from", "that", "this",
  "there", "tonight", "today", "now", "left", "bottle", "bottles", "wine", "wines", "bin", "find",
  "pair", "pairs", "pairing", "dinner", "open", "pour", "serve", "goes", "its", "get", "any", "some",
  "about", "show", "tell", "list", "cellar", "stock", "still", "into", "out",
]);

export type Focus = "bin" | "qty" | "window" | "pairing" | "glass" | "value";

export type Answer = {
  lead: string;
  detail?: string;
  wines: TourWine[];
  focus: Focus;
  next?: TourScreen;
};

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const words = (s: string) => fold(s).split(/[^a-z0-9]+/).filter(Boolean);
const terms = (s: string) => words(s).filter((w) => w.length > 2 && !STOP.has(w));
const stem = (w: string) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w);

const inWindow = (w: TourWine, year: number) => w.from <= year && year <= w.until;
const inStock = (w: TourWine) => w.bottles > 0 || w.remaining > 0;
export const label = (w: TourWine) => `${w.name} ${w.vintage}`;

export function windowText(w: TourWine, currentYear: number): string {
  if (w.until < currentYear) return `Window closed in ${w.until}`;
  if (w.from > currentYear) return `Hold until ${w.from}`;
  if (w.until === currentYear) return "Last year of its window";
  return `Drink now through ${w.until}`;
}

function stockText(w: TourWine): string {
  const sealed = plural(w.bottles, "sealed bottle");
  return w.remaining > 0 ? `${sealed}, plus ${w.remaining} ml open` : sealed;
}

function score(hay: string, query: string[]): number {
  const h = words(hay).map(stem);
  return query.reduce((n, t) => n + (h.includes(stem(t)) ? 1 : 0), 0);
}

function best(wines: TourWine[], query: string[], hay: (w: TourWine) => string): TourWine[] {
  if (query.length === 0) return [];
  const scored = wines.map((w) => ({ w, s: score(hay(w), query) })).filter((x) => x.s > 0);
  const top = Math.max(0, ...scored.map((x) => x.s));
  return scored.filter((x) => x.s === top).map((x) => x.w);
}

const identity = (w: TourWine) =>
  `${w.name} ${w.producer} ${w.vintage} ${w.grape} ${w.region} ${w.country} ${w.colour}`;

function firstDish(w: TourWine): string {
  const dish = w.pairing.split(/[,;.]|\band\b|\bor\b/i)[0]?.trim() ?? "";
  return dish ? dish.charAt(0).toLowerCase() + dish.slice(1) : "";
}

/** Suggested questions for a role, built from the wines on the list. */
export function samples(role: TourRole, wines: TourWine[], currentYear: number): string[] {
  const stocked = wines.filter(inStock);
  const ready = stocked.filter((w) => inWindow(w, currentYear));
  const dishOf = ready.find((w) => firstDish(w)) ?? wines.find((w) => firstDish(w));
  const dish = dishOf ? firstDish(dishOf) : "";
  const named = stocked[Math.min(2, Math.max(0, stocked.length - 1))] ?? wines[0];
  const other = stocked[Math.min(7, Math.max(0, stocked.length - 1))] ?? named;
  const pairing = dish ? `What should I open with ${dish} tonight?` : "What pairs with dinner tonight?";
  const where = named ? `Where is the ${label(named)}?` : "Which bin is it in?";
  const count = other ? `How many bottles of ${other.name} are left?` : "How many bottles are left?";
  const byRole: Record<TourRole, string[]> = {
    collector: [pairing, "What is ready to drink now?", where, count, "What is my cellar worth?"],
    owner: ["What is running low?", pairing, "What is the cellar worth at cost?", where, count],
    manager: [count, where, "What is running low?", "What is open by the glass?", pairing],
    staff: [pairing.replace("should I open", "do I pour"), "What is open by the glass?", where, count],
  };
  return byRole[role];
}

export function answer(raw: string, wines: TourWine[], role: TourRole, currentYear: number): Answer {
  const q = fold(raw).replace(/(drink|open) tonight/, "$1 now");
  const query = terms(raw);
  const routes = ROUTES[role];
  const pick = (...want: TourScreen[]) => want.find((s) => routes.includes(s));
  const named = best(wines, query, identity);
  const ready = (w: TourWine) => inWindow(w, currentYear);

  if (named.length === 1 && /serve with the/.test(q)) {
    const wine = named[0];
    return {
      lead: `Serve the ${label(wine)} with ${wine.pairing.toLowerCase()}.`,
      detail: wine.note, wines: [wine], focus: "pairing", next: pick("cellar"),
    };
  }

  const binToken = words(raw).find((t) => wines.some((w) => fold(w.bin) === t));
  const binWine = binToken ? wines.find((x) => fold(x.bin) === binToken) : undefined;
  if (binWine) {
    return {
      lead: `Bin ${binWine.bin} holds the ${label(binWine)}.`,
      detail: `${stockText(binWine)}. ${windowText(binWine, currentYear)}.`,
      wines: [binWine], focus: "bin", next: pick("cellar"),
    };
  }

  if (/\b(worth|value|valued|cost|costs|invested|margin)\b/.test(q)) {
    if (role === "staff") {
      return {
        lead: "Cost is not part of the staff view.",
        detail: "List prices and by the glass prices are on every wine. Ask about a bottle to see them.",
        wines: [], focus: "value", next: pick("service"),
      };
    }
    const held = wines.filter((w) => w.bottles > 0);
    const total = held.reduce((n, w) => n + w.bottles * w.cost, 0);
    const sealed = held.reduce((n, w) => n + w.bottles, 0);
    if (q.includes("margin")) {
      const list = held.reduce((sum, w) => sum + w.price * w.bottles, 0);
      return {
        lead: list ? `Blended margin is ${pct(list - total, list)}% at list price.` : "No sealed inventory to price.",
        detail: `${usd.format(list)} at list price against ${usd.format(total)} at cost. Open bottles are excluded.`,
        wines: [], focus: "value", next: pick("overview", "insights"),
      };
    }
    const top = [...held].sort((a, b) => b.bottles * b.cost - a.bottles * a.cost || a.id.localeCompare(b.id));
    return {
      lead: `${usd.format(total)} at cost across ${plural(sealed, "sealed bottle")}.`,
      detail: "Open bottles are left out. These hold the most.",
      wines: top, focus: "value", next: pick("insights", "cellar"),
    };
  }

  if (/\b(pair\w*|dinner|supper|lunch|eat\w*|food|cook\w*|menu|dish|tonight)\b|\b(goes?|pour|open|serve|drink) with\b/.test(q)) {
    const stocked = wines.filter(inStock);
    const rank = (a: TourWine, b: TourWine) =>
      Number(ready(b)) - Number(ready(a)) || b.bottles - a.bottles || a.id.localeCompare(b.id);
    const hits = best(stocked, query, (w) => w.pairing).sort(rank);
    if (hits.length > 0) {
      const w = hits[0];
      return {
        lead: !ready(w) ? `The ${label(w)} matches the dish but is outside its window.`
          : w.remaining ? `The ${label(w)} is already open with ${w.remaining} ml left.`
          : `Open the ${label(w)} from bin ${w.bin}.`,
        detail: `It is listed with ${w.pairing.replace(/\.$/, "")}. ${windowText(w, currentYear)}.`,
        wines: hits, focus: "pairing", next: pick("service", "cellar"),
      };
    }
    return {
      lead: query.length === 0 ? "Name the dish and the list will find a bottle." : "No wine on the list names that dish.",
      detail: "These are in their window now. Each shows what it is listed with.",
      wines: stocked.filter(ready).sort(rank), focus: "pairing", next: pick("service", "cellar"),
    };
  }

  if (/\b(low|running out|run out|reorder|restock|last)\b/.test(q)) {
    const low = wines.filter((w) => w.bottles <= 2).sort((a, b) => a.bottles - b.bottles || a.id.localeCompare(b.id));
    const out = low.filter((w) => w.bottles === 0).length;
    return {
      lead: low.length > 0
        ? `${plural(low.length, "wine")} ${low.length === 1 ? "is" : "are"} down to two sealed bottles or fewer.`
        : "Nothing is down to two sealed bottles or fewer.",
      detail: out > 0 ? `${plural(out, "wine")} ${out === 1 ? "has" : "have"} no sealed bottle left.` : undefined,
      wines: low, focus: "qty", next: pick("count", "cellar"),
    };
  }

  if (/\b(where|bin|find|locate|located|shelf)\b/.test(q)) {
    if (named.length > 0) {
      const w = named[0];
      return {
        lead: named.length === 1 ? `The ${label(w)} is in bin ${w.bin}.` : `${plural(named.length, "wine")} match. Each has its own bin.`,
        detail: named.length === 1 ? `${stockText(w)}.` : undefined,
        wines: named, focus: "bin", next: pick("cellar"),
      };
    }
    return {
      lead: "No wine on the list matches that name.",
      detail: `Try a producer, a grape or a bin such as ${wines[0]?.bin ?? "A01"}.`,
      wines: [], focus: "bin", next: pick("cellar"),
    };
  }

  if (/\b(glass|glasses|opened|pouring)\b|\bopen (bottle|bottles|right now|now)\b/.test(q)) {
    const glass = wines.filter((w) => w.glass > 0).sort((a, b) => b.remaining - a.remaining || a.id.localeCompare(b.id));
    const open = glass.filter((w) => w.remaining > 0).length;
    return {
      lead: `${plural(glass.length, "wine")} ${glass.length === 1 ? "is" : "are"} poured by the glass, ${open} with a bottle open.`,
      wines: glass, focus: "glass", next: pick("service", "cellar"),
    };
  }

  if (/\b(how many|how much|quantity|count|stock|left|bottles?)\b/.test(q)) {
    if (named.length > 0) {
      const sealed = named.reduce((n, w) => n + w.bottles, 0);
      const w = named[0];
      return {
        lead: named.length === 1
          ? `${plural(w.bottles, "sealed bottle")} of the ${label(w)}.`
          : `${plural(sealed, "sealed bottle")} across ${plural(named.length, "matching wine")}.`,
        detail: named.length === 1
          ? `${w.remaining > 0 ? `One more is open with ${w.remaining} ml left. ` : ""}It is in bin ${w.bin}.`
          : undefined,
        wines: named, focus: "qty", next: pick("count", "cellar"),
      };
    }
    if (query.some((term) => !["quantity", "count", "total", "sealed", "stock", "your"].includes(term))) {
      return { lead: "No matching wine in the sample cellar.", wines: [], focus: "qty", next: pick("cellar") };
    }
    const sealed = wines.reduce((n, w) => n + w.bottles, 0);
    const open = wines.filter((w) => w.remaining > 0).length;
    return {
      lead: `${plural(sealed, "sealed bottle")} across ${plural(wines.length, "wine")}.`,
      detail: `${plural(open, "bottle")} ${open === 1 ? "is" : "are"} open. The deepest bins come first.`,
      wines: [...wines].sort((a, b) => b.bottles - a.bottles || a.id.localeCompare(b.id)),
      focus: "qty", next: pick("count", "cellar"),
    };
  }

  if (/\b(ready|window|peak|soon|past|hold|drink|drinking|age|aging)\b/.test(q)) {
    const stocked = wines.filter(inStock);
    const now = stocked.filter(ready).sort((a, b) => a.until - b.until || a.id.localeCompare(b.id));
    const closing = now.filter((w) => w.until === currentYear).length;
    const past = stocked.filter((w) => w.until < currentYear).length;
    return {
      lead: `${plural(now.length, "wine")} ${now.length === 1 ? "is" : "are"} in ${now.length === 1 ? "its" : "their"} window in ${currentYear}.`,
      detail: `${closing} in the last year of the window, ${past} already past. Soonest to close comes first.`,
      wines: now, focus: "window", next: pick("insights", "cellar"),
    };
  }

  if (named.length > 0) {
    return {
      lead: named.length === 1 ? `Here is the ${label(named[0])}.` : `${plural(named.length, "wine")} match that.`,
      wines: named, focus: "bin", next: pick("cellar"),
    };
  }

  return {
    lead: "That one is outside what the list can answer.",
    detail: "Ask about a pairing, a bin, a count or a drinking window.",
    wines: [], focus: "bin",
  };
}
