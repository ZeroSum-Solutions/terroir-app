import type { PersonaMode, ServiceRole } from "@/domains/personas/preferences";
import { answer, label, windowText, type Answer } from "../../sample/answers";
import type { StockAction, TourRole, TourWine } from "../../sample/types";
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
  serve: { mode: "service", serviceRole: "server", role: "staff", choice: "I pour and serve", short: "Service", title: "What are you pouring?", hint: "Ask for a wine, bin or dish" },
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
/** An amount someone said, in ml. Null when it is not a whole number of ml, so it is asked again and never guessed. */
function saidAmount(q: string): number | null | undefined {
  // A minus counts with or without a space after it, in any of the common dash forms.
  const found = [...q.matchAll(/([-\u2010-\u2012\u2212\u2013\u2014\uFF0D]\s*)?([\d.,]+)\s*(ml|cl)\b/g)];
  if (found.length === 0) return undefined;
  const [first] = found;
  const [, minus, number, unit] = first;
  // Two amounts, a range ("20 to 30 ml", "1/2 cl") or a worded minus is not one amount to pour.
  const before = q.slice(0, first.index);
  if (found.length > 1 || /(?:\b(?:to|or|minus|negative)|\/)\s*$/.test(before)) return null;
  const ml = !minus && /^\d+(\.\d+)?$/.test(number) ? Number(number) * (unit === "cl" ? 10 : 1) : 0;
  return Number.isSafeInteger(ml) && ml > 0 ? ml : null;
}
const inStock = (wine: TourWine) => wine.bottles > 0 || wine.remaining > 0;
/** Open bottles, the one closest to finished first. */
const pourable = (wines: TourWine[]) => wines.filter((wine) => wine.remaining > 0).sort((a, b) => a.remaining - b.remaining || a.id.localeCompare(b.id));
/** Asks what is open already, not what to open or when. */
const asksOpen = (q: string) => /\b(is|are|already)\b.*\bopen(ed)?\b|\bopen (bottles?|now|right now|already)\b/.test(q) && !/\b(when|should|can|ready|to open|open with)\b/.test(q);
/** Health and diet words the sample list cannot judge, so the tour never answers them with a bottle. */
const HEALTH = /\b(allerg\w*|gluten\w*|sul(?:f|ph)ite\w*|vegans?|pregnan\w*|intoleran\w*|(?:celiac|coeliac)s?)\b/;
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
export function aboutWindow(wine: TourWine, year: number, withStock = true): Reply {
  const words = windowWords(wine, year);
  return { lead: `${words.title}.`, detail: `${words.text}${withStock && wine.remaining > 0 ? ` One is open, with ${wine.remaining} ml.` : ""}`, piece: "window", wines: [wine.id] };
}
/** What a bottle is like, said beside the bottle it belongs to: no bins, stock or cost. */
export const tasting = (wine: TourWine, year: number) => `${wine.note}${stateAt(wine, year) === "ready" ? "" : ` ${windowText(wine, year)}.`}`;

const PIECES: Record<Answer["focus"], Piece> = { bin: "place", qty: "count", window: "window", pairing: "match", glass: "pour", value: "rows" };

export function reply(question: string, wines: TourWine[], persona: AskPersona, year: number): Reply {
  const q = fold(question);
  const { role } = ASK_PERSONAS[persona];
  const discover = persona === "discover";
  if (HEALTH.test(q)) return { lead: "Terroir can’t say what is safe for an allergy. Ask the producer or the label.", piece: "words", wines: [] };
  if (discover && COST.test(q)) return { lead: "Cost isn’t shown here.", piece: "words", wines: [] };

  const one = named(question, wines);
  if (one.length === 0 && asksOpen(q)) {
    const open = pourable(wines).map((wine) => wine.id);
    if (open.length > 0) return { lead: `${open.length} ${open.length === 1 ? "bottle is" : "bottles are"} open.`, piece: discover ? "match" : "pour", wines: open };
    return { lead: "Nothing is open.", piece: "words", wines: [] };
  }
  if (one.length === 1 && !COST.test(q)) {
    const wine = one[0];
    if (discover && !inStock(wine)) return { lead: `The ${label(wine)} is finished.`, piece: "words", wines: [] };
    if (!discover && /^\s*pour\b/.test(q)) {
      const amount = saidAmount(q), about = aboutPour(wine, amount ?? undefined);
      return amount === null && about.piece === "pour" ? { ...about, lead: "How many ml?" } : about;
    }
    if (asksOpen(q)) return wine.remaining > 0 ? { lead: "Yes, it’s open.", piece: discover ? "match" : "pour", wines: [wine.id] } : { lead: "No, it isn’t open.", piece: discover ? "match" : "place", wines: [wine.id] };
    if (/\b(when|ready|window|peak|past|age|aging|drink|open)\b/.test(q)) return aboutWindow(wine, year, !discover);
    if (discover) return { lead: "Try this one.", piece: "match", wines: [wine.id] };
  }

  // A finished wine is never suggested to someone choosing one.
  const offered = discover ? wines.filter(inStock) : wines;
  let found = answer(question, offered, role, year);
  // Someone choosing a wine usually just names the dish.
  if (discover && found.wines.length === 0) found = answer(`What goes with ${question}?`, offered, role, year);
  const ids = found.wines.map((wine) => wine.id);
  if (ids.length === 0) return { lead: found.lead, detail: found.detail, piece: "words", wines: [] };
  if (discover) {
    if (found.lead.startsWith("No sample wine")) return { lead: "No exact match for that dish.", detail: "These are all good to drink now.", piece: "match", wines: ids };
    const chosen = ids.length === 1 || found.focus === "pairing" || found.focus === "window" || found.focus === "bin";
    return { lead: chosen ? "Try this one." : "Here’s what we have.", piece: "match", wines: ids };
  }
  // "Open for pouring" leads with bottles that are open; the sealed ones have their own answer.
  if (found.focus === "glass") {
    const open = found.wines.filter((wine) => wine.remaining > 0).map((wine) => wine.id);
    return open.length > 0
      ? { lead: `${open.length} ${open.length === 1 ? "bottle is" : "bottles are"} open.`, piece: "pour", wines: open }
      : { lead: "Nothing is open.", detail: "These are sold by the glass.", piece: "place", wines: ids };
  }
  const single = found.wines[0];
  if (ids.length === 1 && found.focus === "qty") return {
    lead: single.bottles > 0 ? `Here’s the ${label(single)}.` : single.remaining > 0 ? `No sealed ${label(single)} left.` : `The ${label(single)} is out.`,
    ...(single.remaining > 0 ? { detail: `One ${single.bottles > 0 ? "more " : ""}is open, with ${single.remaining} ml.` } : {}), piece: "count", wines: ids };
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
    case "serve": return { piece: "pour", wines: pourable(wines) };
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

/** The change a piece can lead to. Someone only choosing a wine changes nothing, and a bottle that is too young is not opened. */
export function nextMove(piece: Piece, wine: TourWine, persona: AskPersona, year: number): { action: StockAction; words: string } | null {
  const move = moveFor(piece, wine, persona);
  return move && (move.action === "drink" || move.action === "open") && stateAt(wine, year) === "young" ? null : move;
}
function moveFor(piece: Piece, wine: TourWine, persona: AskPersona): { action: StockAction; words: string } | null {
  if (persona === "discover") return null;
  if (piece === "pour" && wine.remaining > 0) return { action: "pour", words: "Pour" };
  if (piece === "count") return { action: "count", words: "Save count" };
  if (persona === "collect") return wine.bottles > 0 ? { action: "drink", words: "Open one" } : null;
  // The year is the answer there; pouring from an open bottle is another question.
  if (piece === "window" && wine.remaining > 0) return null;
  if (wine.bottles === 0) return wine.remaining > 0 ? { action: "pour", words: "Pour" } : null;
  return wine.glass > 0 && wine.remaining === 0 ? { action: "open", words: "Open for the glass" } : wine.remaining > 0 ? { action: "pour", words: "Pour" } : { action: "drink", words: "Open one" };
}
