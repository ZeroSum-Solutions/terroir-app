import type { TourRole, TourScreen, TourWine } from "./types";
import { pct, plural, usd } from "./windows";

/**
 * Scripted answers for the sample cellar tour. A question is matched with
 * plain keyword rules against the in-memory sample list. The tour's own code
 * calls no model and makes no request. Staff never see cost or margin.
 */

export const LIMIT = 4;

const ROUTES: Record<TourRole, TourScreen[]> = {
  collector: ["cellar", "atlas", "insights"],
  owner: ["overview", "insights", "cellar", "service", "count"],
  manager: ["count", "cellar", "service", "insights"],
  staff: ["service", "cellar"],
};

export const SCREEN_LABEL: Record<TourScreen, string> = {
  cellar: "Go to the cellar",
  atlas: "Go to the atlas",
  insights: "Go to insights",
  service: "Go to service",
  count: "Go to the count",
  overview: "Go to the overview",
};

const STOP = new Set([
  "the", "and", "for", "with", "what", "whats", "which", "where", "when", "how", "many", "much",
  "are", "is", "our", "you", "have", "has", "does", "can", "should", "would", "from", "that", "this",
  "there", "tonight", "today", "now", "left", "bottle", "bottles", "wine", "wines", "bin", "find",
  "pair", "pairs", "pairing", "dinner", "open", "pour", "serve", "goes", "its", "get", "any", "some",
  "about", "show", "tell", "list", "cellar", "stock", "still", "into", "out", "food", "suits", "suit",
  "holds", "hold", "year", "drink", "close", "running", "hand",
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
  if (w.until < currentYear) return `Past its best since ${w.until + 1}`;
  if (w.from > currentYear) return `Rest it until ${w.from}`;
  if (w.until === currentYear) return "Final year to drink it";
  return `Good to drink until ${w.until}`;
}

function stockText(w: TourWine): string {
  const sealed = plural(w.bottles, "sealed bottle");
  return w.remaining > 0 ? `${sealed} and an open one with ${w.remaining} ml` : sealed;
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

/** The main dish of a pairing, lower case, without its sides. */
function dishOf(w: TourWine): string {
  const dish = w.pairing.split(/\bwith\b|[,;.]/i)[0]?.trim() ?? "";
  return dish ? dish.charAt(0).toLowerCase() + dish.slice(1) : "";
}

/** Suggested questions for a role, built from the wines in the sample. */
export function samples(role: TourRole, wines: TourWine[], currentYear: number): string[] {
  const stocked = wines.filter((w) => w.bottles > 0);
  const ready = stocked.filter((w) => inWindow(w, currentYear));
  const source = ready[ready.length - 1] ?? wines.find((w) => dishOf(w));
  const dish = source ? dishOf(source) : "";
  const placed = stocked[Math.min(4, Math.max(0, stocked.length - 1))] ?? wines[0];
  const counted = stocked[Math.min(9, Math.max(0, stocked.length - 1))] ?? placed;
  const pairing = dish ? `Which bottle goes with ${dish}?` : "Which bottle goes with dinner?";
  const where = placed ? `Which bin holds the ${label(placed)}?` : "Which bin holds it?";
  const count = counted ? `How many ${counted.name} do I have?` : "How many bottles do I have?";
  const pouring = "Which bottles are open for pouring?";
  const low = "Which wines are close to running out?";
  const byRole: Record<TourRole, string[]> = {
    collector: [pairing, "What should I drink this year?", where, count, "What did my cellar cost?"],
    owner: [low, pairing, "What is the stock worth at cost?", where, count],
    manager: [count, where, low, pouring, pairing],
    staff: [dish ? `What can I pour with ${dish}?` : "What can I pour with dinner?", pouring, where, count],
  };
  return byRole[role];
}

export function answer(raw: string, wines: TourWine[], role: TourRole, currentYear: number): Answer {
  const q = fold(raw);
  const query = terms(raw);
  const routes = ROUTES[role];
  const pick = (...want: TourScreen[]) => want.find((s) => routes.includes(s));
  const named = best(wines, query, identity);
  const ready = (w: TourWine) => inWindow(w, currentYear);

  if (named.length === 1 && /\bsuits? the\b/.test(q)) {
    const wine = named[0];
    return {
      lead: `Try the ${label(wine)} alongside ${wine.pairing.toLowerCase()}.`,
      detail: wine.note, wines: [wine], focus: "pairing", next: pick("cellar"),
    };
  }

  const binToken = words(raw).find((t) => wines.some((w) => fold(w.bin) === t));
  const binWine = binToken ? wines.find((x) => fold(x.bin) === binToken) : undefined;
  if (binWine) {
    return {
      lead: `The ${label(binWine)} sits in bin ${binWine.bin}.`,
      detail: `${stockText(binWine)}. ${windowText(binWine, currentYear)}.`,
      wines: [binWine], focus: "bin", next: pick("cellar"),
    };
  }

  if (/\b(worth|value|valued|cost|costs|invested|margin|spent|spend)\b/.test(q)) {
    if (role === "staff") {
      return {
        lead: "The staff view leaves cost out.",
        detail: "Every wine still shows its list and glass price. Open one to see them.",
        wines: [], focus: "value", next: pick("service"),
      };
    }
    const held = wines.filter((w) => w.bottles > 0);
    const total = held.reduce((n, w) => n + w.bottles * w.cost, 0);
    const sealed = held.reduce((n, w) => n + w.bottles, 0);
    if (q.includes("margin")) {
      const list = held.reduce((sum, w) => sum + w.price * w.bottles, 0);
      return {
        lead: list ? `Sealed stock carries a ${pct(list - total, list)}% margin at list price.` : "There is no sealed stock to price.",
        detail: `List price ${usd.format(list)}, cost ${usd.format(total)}. Open bottles are not counted.`,
        wines: [], focus: "value", next: pick("overview", "insights"),
      };
    }
    const top = [...held].sort((a, b) => b.bottles * b.cost - a.bottles * a.cost || a.id.localeCompare(b.id));
    return {
      lead: `The ${plural(sealed, "sealed bottle")} cost ${usd.format(total)} in all.`,
      detail: "Open bottles are not counted. The largest holdings by cost come first.",
      wines: top, focus: "value", next: pick("insights", "cellar"),
    };
  }

  if (/\b(pair\w*|dinner|supper|lunch|eat\w*|food|cook\w*|menu|dish)\b|\b(goes?|go|pour|open|serve|drink) with\b/.test(q)) {
    const stocked = wines.filter(inStock);
    const rank = (a: TourWine, b: TourWine) =>
      Number(ready(b)) - Number(ready(a)) || b.bottles - a.bottles || a.id.localeCompare(b.id);
    const hits = best(stocked, query, (w) => w.pairing).sort(rank);
    if (hits.length > 0) {
      const w = hits[0];
      return {
        lead: !ready(w) ? `The ${label(w)} suits that dish, but it is not in its drinking window.`
          : w.remaining ? `The ${label(w)} is open already, with ${w.remaining} ml to pour.`
          : `Take the ${label(w)} from bin ${w.bin}.`,
        detail: `Its suggested match is ${w.pairing.toLowerCase().replace(/\.$/, "")}. ${windowText(w, currentYear)}.`,
        wines: hits, focus: "pairing", next: pick("service", "cellar"),
      };
    }
    return {
      lead: query.length === 0 ? "Say which dish, and the sample list will suggest a bottle." : "No sample wine is matched to that dish.",
      detail: "These are in their drinking window now, each with its suggested match.",
      wines: stocked.filter(ready).sort(rank), focus: "pairing", next: pick("service", "cellar"),
    };
  }

  if (/\b(low|running out|run out|reorder|restock|last)\b/.test(q)) {
    const low = wines.filter((w) => w.bottles <= 2).sort((a, b) => a.bottles - b.bottles || a.id.localeCompare(b.id));
    const out = low.filter((w) => w.bottles === 0).length;
    return {
      lead: low.length > 0
        ? `${plural(low.length, "wine")} ${low.length === 1 ? "has" : "have"} two sealed bottles or fewer.`
        : "Every wine has more than two sealed bottles.",
      detail: out > 0 ? `${plural(out, "wine")} ${out === 1 ? "is" : "are"} out of sealed stock.` : undefined,
      wines: low, focus: "qty", next: pick("count", "cellar"),
    };
  }

  if (/\b(where|bin|find|locate|located|shelf|holds)\b/.test(q)) {
    if (named.length > 0) {
      const w = named[0];
      return {
        lead: named.length === 1 ? `Bin ${w.bin} holds the ${label(w)}.` : `${plural(named.length, "wine")} fit that. Each sits in its own bin.`,
        detail: named.length === 1 ? `${stockText(w)}.` : undefined,
        wines: named, focus: "bin", next: pick("cellar"),
      };
    }
    return {
      lead: "No sample wine goes by that name.",
      detail: `Try a producer, a grape or a bin like ${wines[0]?.bin ?? "A1"}.`,
      wines: [], focus: "bin", next: pick("cellar"),
    };
  }

  if (/\b(glass|glasses|opened|pouring)\b|\bopen (bottle|bottles|right now|now)\b/.test(q)) {
    const glass = wines.filter((w) => w.glass > 0).sort((a, b) => b.remaining - a.remaining || a.id.localeCompare(b.id));
    const open = glass.filter((w) => w.remaining > 0).length;
    return {
      lead: `${plural(glass.length, "wine")} ${glass.length === 1 ? "is" : "are"} sold by the glass. ${open} ${open === 1 ? "has" : "have"} a bottle open.`,
      wines: glass, focus: "glass", next: pick("service", "cellar"),
    };
  }

  if (/\b(how many|how much|quantity|count|stock|left|bottles?)\b/.test(q)) {
    if (named.length > 0) {
      const sealed = named.reduce((n, w) => n + w.bottles, 0);
      const w = named[0];
      return {
        lead: named.length === 1
          ? `You have ${plural(w.bottles, "sealed bottle")} of the ${label(w)}.`
          : `${plural(named.length, "matching wine")} hold ${plural(sealed, "sealed bottle")} between them.`,
        detail: named.length === 1
          ? `${w.remaining > 0 ? `There is also an open bottle with ${w.remaining} ml. ` : ""}Find it in bin ${w.bin}.`
          : undefined,
        wines: named, focus: "qty", next: pick("count", "cellar"),
      };
    }
    if (query.some((term) => !["quantity", "count", "total", "sealed", "stock", "your"].includes(term))) {
      return { lead: "Nothing in the sample cellar fits that.", wines: [], focus: "qty", next: pick("cellar") };
    }
    const sealed = wines.reduce((n, w) => n + w.bottles, 0);
    const open = wines.filter((w) => w.remaining > 0).length;
    return {
      lead: `The sample holds ${plural(sealed, "sealed bottle")} of ${plural(wines.length, "wine")}.`,
      detail: `${plural(open, "bottle")} ${open === 1 ? "is" : "are"} open as well. The fullest bins come first.`,
      wines: [...wines].sort((a, b) => b.bottles - a.bottles || a.id.localeCompare(b.id)),
      focus: "qty", next: pick("count", "cellar"),
    };
  }

  if (/\b(ready|window|peak|soon|past|drink|drinking|age|aging|year)\b/.test(q)) {
    const stocked = wines.filter(inStock);
    const now = stocked.filter(ready).sort((a, b) => a.until - b.until || a.id.localeCompare(b.id));
    const closing = now.filter((w) => w.until === currentYear).length;
    const past = stocked.filter((w) => w.until < currentYear).length;
    return {
      lead: `${plural(now.length, "wine")} ${now.length === 1 ? "is" : "are"} good to drink in ${currentYear}.`,
      detail: `${closing} ${closing === 1 ? "is" : "are"} in the final year and ${past} ${past === 1 ? "is" : "are"} already past. The first to close comes first.`,
      wines: now, focus: "window", next: pick("insights", "cellar"),
    };
  }

  if (named.length > 0) {
    return {
      lead: named.length === 1 ? `This is the ${label(named[0])}.` : `${plural(named.length, "wine")} fit that.`,
      wines: named, focus: "bin", next: pick("cellar"),
    };
  }

  return {
    lead: "The sample list has no answer for that.",
    detail: "Ask about a dish, a bin, a bottle count or a drinking window.",
    wines: [], focus: "bin",
  };
}
