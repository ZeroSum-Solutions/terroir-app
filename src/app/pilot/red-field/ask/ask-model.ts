import type { PersonaMode, ServiceRole } from "@/domains/personas/preferences";
import { answer, label, windowText, type Answer } from "../../tour/answers";
import type { StockAction, TourRole, TourWine } from "../../tour/types";
import { openingOrder, stateAt, windowWords } from "../model";

/**
 * The conversation behind the Ask preview. A question becomes one typed piece
 * from a fixed set. It runs on the sample cellar's keyword rules: no model is
 * called, and nothing here changes stock.
 */
export type AskPersona = "serve" | "run" | "collect" | "discover";
export type Piece = "pour" | "window" | "count" | "place" | "match" | "rows" | "words";
export type Reply = { lead: string; detail?: string; piece: Piece; wines: string[]; amount?: number; money?: boolean };

type PersonaContent = {
  mode: PersonaMode; serviceRole?: ServiceRole; role: TourRole;
  /** The person's own words, on the first screen. */
  choice: string; short: string; title: string; hint: string;
};
export const ASK_PERSONAS: Record<AskPersona, PersonaContent> = {
  serve: { mode: "service", serviceRole: "server", role: "staff", choice: "I pour and serve", short: "Service", title: "What are you pouring?", hint: "Ask for a wine, a bin or a dish" },
  run: { mode: "service", serviceRole: "owner", role: "owner", choice: "I run the wine program", short: "Program", title: "What needs you today?", hint: "Ask about stock, cost or a wine" },
  collect: { mode: "collector", role: "collector", choice: "I keep a collection", short: "Collection", title: "What will you open?", hint: "Ask about a bottle or a year" },
  // Discovery reads as staff do, so cost never reaches someone who is only choosing a wine.
  discover: { mode: "discovery", role: "staff", choice: "I want a good bottle", short: "Discover", title: "What’s for dinner?", hint: "Name a dish or a wine" },
};
export const PERSONA_ORDER = Object.keys(ASK_PERSONAS) as AskPersona[];
export const askPersona = (value: unknown): AskPersona | null => PERSONA_ORDER.find((id) => id === value) ?? null;

const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const named = (question: string, wines: TourWine[]) => {
  const said = new Set(fold(question).split(/[^a-z0-9]+/));
  return wines.filter((wine) => said.has(fold(wine.name)));
};
const COST = /\b(worth|value[ds]?|costs?|invested|margin|spent|spend)\b/;

export function aboutPour(wine: TourWine, amount?: number): Reply {
  if (wine.remaining === 0) return {
    lead: `The ${label(wine)} isn’t open.`,
    detail: wine.bottles > 0 ? `There ${wine.bottles === 1 ? "is 1 sealed bottle" : `are ${wine.bottles} sealed bottles`} in bin ${wine.bin}.` : "There are no sealed bottles left either.",
    piece: "place", wines: [wine.id],
  };
  const enough = amount === undefined || amount <= wine.remaining;
  return { lead: enough ? "Ready to pour." : `Only ${wine.remaining} ml is left.`, piece: "pour", wines: [wine.id], ...(amount && enough ? { amount } : {}) };
}
export function aboutWindow(wine: TourWine, year: number): Reply {
  const words = windowWords(wine, year);
  return { lead: `${words.title}.`, detail: words.text, piece: "window", wines: [wine.id] };
}
/** A suggestion for someone choosing a wine: no bins, stock or cost. */
function suggestion(wine: TourWine, year: number): Pick<Reply, "lead" | "detail"> {
  return { lead: `Try the ${label(wine)}.`, detail: `${wine.note}${stateAt(wine, year) === "ready" ? "" : ` ${windowText(wine, year)}.`}` };
}

const PIECES: Record<Answer["focus"], Piece> = { bin: "place", qty: "count", window: "window", pairing: "match", glass: "pour", value: "rows" };

export function reply(question: string, wines: TourWine[], persona: AskPersona, year: number): Reply {
  const q = fold(question);
  const { role } = ASK_PERSONAS[persona];
  const discover = persona === "discover";
  if (discover && COST.test(q)) return { lead: "Cost isn’t shown here.", detail: "Each suggestion shows its list price.", piece: "words", wines: [] };

  const one = named(question, wines);
  if (one.length === 1 && !COST.test(q)) {
    const wine = one[0];
    if (!discover && /^\s*pour\b/.test(q)) {
      const amount = Number(/\b(\d{2,3})\s*ml\b/.exec(q)?.[1]);
      return aboutPour(wine, Number.isSafeInteger(amount) && amount > 0 ? amount : undefined);
    }
    if (/\b(when|ready|window|peak|past|age|aging|drink|open)\b/.test(q)) return aboutWindow(wine, year);
    if (discover) return { ...suggestion(wine, year), piece: "match", wines: [wine.id] };
  }

  let found = answer(question, wines, role, year);
  // Someone choosing a wine usually just names the dish.
  if (discover && found.wines.length === 0) found = answer(`What goes with ${question}?`, wines, role, year);
  const ids = found.wines.map((wine) => wine.id);
  if (ids.length === 0) return { lead: found.lead, detail: found.detail, piece: "words", wines: [] };
  if (discover) {
    const pick = found.wines[0];
    if (found.focus === "pairing" || found.focus === "window" || found.focus === "bin") {
      return { ...suggestion(pick, year), ...(found.lead.startsWith("No sample wine") ? { lead: "No exact match for that dish.", detail: "These are all good to drink now." } : {}), piece: "match", wines: ids };
    }
    return { lead: ids.length === 1 ? found.lead : "Here’s what we have.", piece: "match", wines: ids };
  }
  // "Open for pouring" leads with bottles that are open; the sealed ones have their own answer.
  if (found.focus === "glass") {
    const open = found.wines.filter((wine) => wine.remaining > 0).map((wine) => wine.id);
    return open.length > 0
      ? { lead: `${open.length} ${open.length === 1 ? "bottle is" : "bottles are"} open.`, piece: "pour", wines: open }
      : { lead: "Nothing is open.", detail: "These are sold by the glass.", piece: "place", wines: ids };
  }
  const single = found.wines[0];
  if (ids.length === 1 && found.focus === "qty") return { lead: single.bottles === 0 ? `The ${label(single)} is out.` : `Here’s the ${label(single)}.`, ...(single.remaining > 0 ? { detail: `One more is open, with ${single.remaining} ml.` } : {}), piece: "count", wines: ids };
  if (ids.length === 1 && found.focus === "bin") return { lead: `Here’s the ${label(single)}.`, piece: "place", wines: ids };
  const many = ids.length > 1 && (found.focus === "qty" || found.focus === "bin" || found.focus === "value");
  return { lead: found.lead, detail: found.detail, piece: many ? "rows" : PIECES[found.focus], wines: ids, ...(found.focus === "value" ? { money: true } : {}) };
}

/** The dish a wine is matched to, without its sides. */
export const dish = (wine: TourWine) => wine.pairing.split(/\bwith\b|[,;.]/i)[0].trim();

export type Opening = { wines: TourWine[]; piece: Piece };
/** What a person sees before asking: one short set, already in order of need. */
export function opening(persona: AskPersona, wines: TourWine[], year: number): Opening {
  const order = openingOrder(wines, year);
  switch (persona) {
    case "serve": return { piece: "pour", wines: wines.filter((wine) => wine.remaining > 0).sort((a, b) => a.remaining - b.remaining || a.id.localeCompare(b.id)) };
    case "run": return { piece: "count", wines: wines.filter((wine) => wine.bottles <= 2).sort((a, b) => a.bottles - b.bottles || a.id.localeCompare(b.id)) };
    case "collect": return { piece: "window", wines: order.filter((wine) => stateAt(wine, year) === "ready") };
    case "discover": {
      const seen = new Set<string>();
      return { piece: "match", wines: order.filter((wine) => stateAt(wine, year) === "ready" && !seen.has(dish(wine)) && Boolean(seen.add(dish(wine)))).slice(0, 5) };
    }
  }
}

/** Three things worth asking, shown only while the ask bar is in use. */
export function suggestions(persona: AskPersona, wines: TourWine[], year: number): string[] {
  const [first, second] = opening("discover", wines, year).wines;
  const meal = `What goes with ${dish(first ?? wines[0]).toLowerCase()}?`;
  const placed = openingOrder(wines, year)[4] ?? wines[0];
  switch (persona) {
    case "serve": return ["Which bottles are open?", meal, `Which bin holds the ${placed.name}?`];
    case "run": return ["What is running low?", "What is the stock worth at cost?", `How many ${placed.name} do I have?`];
    case "collect": return ["What should I drink this year?", `When should I open the ${placed.name}?`, "What did my cellar cost?"];
    case "discover": return [meal, `What goes with ${dish(second ?? wines[0]).toLowerCase()}?`, "What is good to drink now?"];
  }
}

/** The change a piece can lead to. Someone only choosing a wine changes nothing. */
export function nextMove(piece: Piece, wine: TourWine, persona: AskPersona): { action: StockAction; words: string } | null {
  if (persona === "discover") return null;
  if (piece === "pour" && wine.remaining > 0) return { action: "pour", words: "Pour" };
  if (piece === "count") return { action: "count", words: "Save count" };
  if (wine.bottles === 0) return null;
  if (persona === "collect") return { action: "drink", words: "Open one" };
  return wine.glass > 0 && wine.remaining === 0 ? { action: "open", words: "Open for the glass" } : wine.remaining > 0 ? { action: "pour", words: "Pour" } : { action: "drink", words: "Open one" };
}
