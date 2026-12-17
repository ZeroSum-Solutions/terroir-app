import { matchIntent } from "@/lens/features/ask/intents";
import type { Card, SentencePart } from "./cards";
import { DEMO_YEAR } from "./fixtures";
import { countProgress, drinkSoon, openBottles, pickFor, stockAt } from "./selectors";
import type { DemoState } from "./types";

export const UNKNOWN_SENTENCE = "I can find a wine, log a pour or show what is open.";
/** The Collector fallback: only what the cellar questions answer, never a pour, an open bottle or a count. */
export const COLLECTOR_UNKNOWN_SENTENCE = "I can locate a bottle, suggest a wine for dinner or show what to drink soon.";

/** Where the stock time lives is selectors.ts; screens keep importing it from here. */
export { stockAt } from "./selectors";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const sentence = (lead: string, chips: SentencePart[]): SentencePart[] => {
  const parts: SentencePart[] = [{ text: lead }];
  chips.forEach((chip, i) => {
    if (i > 0) parts.push({ text: i === chips.length - 1 ? " and " : ", " });
    parts.push(chip);
  });
  parts.push({ text: "." });
  return parts;
};

function composeService(state: DemoState, at: number): Card[] {
  const source = { kind: "stock" as const, at };
  const { delivery } = state;
  const receive: Card = { id: `receive-${delivery.deliveryId}`, kind: "receive.commit", source: { kind: "suggested", why: `Delivery ${delivery.reference} arrived and is not in stock yet.` }, deliveryId: delivery.deliveryId };
  const open: Card[] = openBottles(state).map(({ bottle }) => ({ id: `open-${bottle.bottleId}`, kind: "open-bottle", source, bottleId: bottle.bottleId }));
  const progress = countProgress(state);
  const count: Card = { id: `count-${state.count.countId}`, kind: "count-progress", source, placeId: progress.placeId, shelfId: progress.shelfId };
  const chips: SentencePart[] = [];
  if (delivery.status !== "received") chips.push({ label: "1 delivery to receive", targetCardId: receive.id });
  if (open.length > 0) chips.push({ label: plural(open.length, "bottle open", "bottles open"), targetCardId: open[0].id });
  chips.push({ label: progress.status === "saved" ? `${progress.label} counted` : `${progress.label}: ${progress.counted} of ${progress.total} counted`, targetCardId: count.id });
  const brief: Card = { id: "brief-service", kind: "brief", source, sentence: sentence("Today: ", chips) };
  // The proposal stays after it resolves, so its status (Received, Not now, Undone) stays readable.
  return [brief, ...[receive].slice(0, 3), ...open, count];
}

function composeCollector(state: DemoState): Card[] {
  const rule = (why: string) => ({ kind: "rule" as const, why });
  const soon = drinkSoon(state, DEMO_YEAR);
  const pick = pickFor(state, "dinner", DEMO_YEAR);
  const wineIds = [...new Set(state.collector.bottles.map((bottle) => bottle.wineId))].slice(0, 5);
  const cards: Card[] = [];
  const chips: SentencePart[] = [];
  if (soon.length > 0) {
    cards.push({ id: "drink-soon", kind: "drink-soon", source: rule("Windows that close by next year, soonest first."), bottleIds: soon.slice(0, 3).map((b) => b.bottleId) });
    chips.push({ label: plural(soon.length, "bottle to drink soon", "bottles to drink soon"), targetCardId: "drink-soon" });
  }
  if (pick) {
    cards.push({ id: "pick", kind: "pick", source: rule("In its window now, closing soonest, best style fit."), bottleId: pick.bottle.bottleId, reason: pick.reason, alternativeBottleId: pick.alternative?.bottleId ?? null });
    chips.push({ label: "tonight's pick", targetCardId: "pick" });
  }
  if (wineIds.length > 0) cards.push({ id: "stock-rows", kind: "stock-rows", source: rule("Wines in this cellar."), wineIds });
  const brief: Card = { id: "brief-collector", kind: "brief", source: rule("Read from your cellar windows."),
    sentence: chips.length > 0 ? sentence("Tonight: ", chips) : [{ text: "Nothing in the cellar needs drinking soon." }] };
  return [brief, ...cards];
}

export function composeToday(state: DemoState, mode: "service" | "collector", _now: number): Card[] {
  return mode === "service" ? composeService(state, stockAt(state)) : composeCollector(state);
}

export function composeAnswer(state: DemoState, sentence: string, now: number, mode: "service" | "collector" = "service"): Card[] {
  return matchIntent(state, sentence, now, mode) ?? [{ id: "answer-note", kind: "note", source: { kind: "rule", why: "No rule matched the question." },
    text: mode === "collector" ? COLLECTOR_UNKNOWN_SENTENCE : UNKNOWN_SENTENCE }];
}
