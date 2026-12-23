import { z } from "zod";

import type { AgentEntity } from "@/domains/agents/context";
import type { ModelMessage } from "@/domains/agents/model";
import type { StockGroup, StockOnHandOutput } from "@/domains/agents/tools/stock-on-hand";
import { wineWithKind } from "./follow-up/options";
import { normalizeText } from "./parse-intent";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const BOTTLE_REF = new RegExp(`^bottle:(${UUID})$`, "i");
const LOT_REF = new RegExp(`^stock_lot:(${UUID})@(${UUID})$`, "i");

const stockEnvelopeSchema = z.object({
  data: z.object({
    asOf: z.string(),
    coverageScope: z.literal("active_places"),
    uncountedBottles: z.union([z.object({ count: z.number().int().min(1) }), z.object({ count: z.null() })]).optional(),
    groups: z.array(z.union([
      z.object({
        coverage: z.literal("complete"),
        packageId: z.string(),
        wineId: z.string(),
        wine: z.string(),
        locationId: z.string(),
        place: z.string(),
        evidenceIds: z.array(z.string()),
        packageKind: z.string().optional(),
        setupNeeded: z.array(z.string()).optional(),
        sealedPackages: z.number().int().min(0),
        openBottles: z.number().int().min(0),
        openRemainingMl: z.number().int().min(0),
      }),
      z.object({
        coverage: z.literal("partial"),
        packageId: z.string(),
        wineId: z.string(),
        wine: z.string(),
        locationId: z.string(),
        place: z.string(),
        evidenceIds: z.array(z.string()),
        packageKind: z.enum(["can", "bag_in_box", "keg"]).optional(),
        setupNeeded: z.array(z.string()).optional(),
        sealedPackagesAtLeast: z.number().int().min(1).optional(),
        openBottlesAtLeast: z.number().int().min(1).optional(),
        reason: z.string(),
      }),
    ])),
    totalsAtActivePlaces: z.object({
      sealedPackages: z.number().int().min(0),
      openBottles: z.number().int().min(0),
      openRemainingMl: z.number().int().min(0),
      groups: z.number().int().min(0),
    }).optional(),
  }),
  truncated: z.boolean(),
});

export type StockTurnResult =
  | { status: "none" }
  | { status: "ok"; output: StockOnHandOutput; truncated: boolean }
  | { status: "refused"; code: string; note?: string }
  | { status: "error"; error: string; code?: string };

export type CountCandidate =
  | { kind: "sealed"; lotId: string; custodyLocationId: string; group: StockGroup }
  | { kind: "bottle"; bottleId: string; group: StockGroup };

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A wine as the replies name it, with its container unless that is a bottle. */
export const groupName = (group: StockGroup) => (group.packageKind ? wineWithKind(group.wine, group.packageKind) : group.wine);

/** Reads the latest `stock_on_hand` tool outcome produced after the latest user message. */
export function readCurrentTurnStock(messages: readonly ModelMessage[]): StockTurnResult {
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") {
      lastUserIndex = i;
      break;
    }
  }
  const turnMessages = messages.slice(lastUserIndex + 1);
  const stockCallIds = new Set<string>();
  for (const message of turnMessages) {
    if (message.role !== "assistant" || !message.callId) continue;
    const parsed = safeJsonParse(message.text);
    if (parsed && typeof parsed === "object" && (parsed as { tool?: unknown }).tool === "stock_on_hand") {
      stockCallIds.add(message.callId);
    }
  }

  let latest: StockTurnResult = { status: "none" };
  for (const message of turnMessages) {
    if (message.role !== "tool") continue;
    const matchedCall = message.callId !== undefined && stockCallIds.has(message.callId);
    const parsed = safeJsonParse(message.text);
    if (!parsed || typeof parsed !== "object") {
      if (matchedCall) latest = { status: "error", error: "unreadable" };
      continue;
    }
    const record = parsed as Record<string, unknown>;

    const ok = stockEnvelopeSchema.safeParse(record);
    if (ok.success && (matchedCall || stockCallIds.size === 0)) {
      latest = { status: "ok", output: ok.data.data, truncated: ok.data.truncated };
      continue;
    }
    if (!matchedCall) continue;
    if (typeof record.refused === "string") {
      latest = { status: "refused", code: record.refused, ...(typeof record.note === "string" ? { note: record.note } : {}) };
    } else if (typeof record.error === "string") {
      latest = { status: "error", error: record.error, ...(typeof record.code === "string" ? { code: record.code } : {}) };
    } else {
      // An answer this reader can't follow is still an answer: asking again would only return it again.
      latest = { status: "error", error: "unreadable" };
    }
  }
  return latest;
}

const wordsOf = (text: string) => normalizeText(text).split(" ").filter(Boolean);

/** Whether every word is a whole word of the text. "Rose" is not in "Prosecco", and "bar" is not in "Barrel Room". */
export function fieldMatchesTokens(field: string, tokens: readonly string[]): boolean {
  const words = new Set(wordsOf(field));
  return tokens.every((token) => words.has(token));
}

/** Whether every word is one, or starts one. Only ever a suggestion: nothing is added up or counted from it. */
function fieldStartsTokens(field: string, tokens: readonly string[]): boolean {
  const words = wordsOf(field);
  return tokens.every((token) => words.some((word) => word === token || (token.length > 2 && !/^\d+$/.test(token) && word.startsWith(token))));
}

/** "Meadow at Dawn": what was read as a place stands after "in" or "at" in the wine's own name. */
function namesPlaceItself(wine: string, placeTokens: readonly string[]): boolean {
  const words = wordsOf(wine).filter((word) => word !== "the");
  return words.some((word, at) => (word === "in" || word === "at") && placeTokens.every((token, offset) => words[at + 1 + offset] === token));
}

export function groupMatchesEntity(group: StockGroup, entity: AgentEntity): boolean {
  const id = entity.id.toLowerCase();
  if (entity.kind === "package") return group.packageId.toLowerCase() === id;
  if (entity.kind === "wine") return group.wineId.toLowerCase() === id;
  if (entity.kind === "bottle") return group.evidenceIds.some((ref) => ref.toLowerCase() === `bottle:${id}`);
  return false;
}

export type StockMatch = {
  groups: StockGroup[];
  /** The names only start with what was said, so they are shown and never added up. */
  close: boolean;
};

/**
 * The stock a question is about. A place that was said is only ever held
 * against places: when none has that name, no wine is shown in its stead.
 */
export function matchStock(groups: readonly StockGroup[], wineTokens: readonly string[], placeTokens: readonly string[], options: { entity?: AgentEntity; isThisRef?: boolean } = {}): StockMatch {
  const all = (kept: StockGroup[], close = false): StockMatch => ({ groups: kept, close });
  if (wineTokens.length === 0 && placeTokens.length === 0) {
    const { entity } = options;
    return all(options.isThisRef && entity ? groups.filter((group) => groupMatchesEntity(group, entity)) : [...groups]);
  }
  const inPlace = groups.filter((group) => fieldMatchesTokens(group.place, placeTokens));
  const byWine = inPlace.filter((group) => fieldMatchesTokens(group.wine, wineTokens));
  if (byWine.length > 0) return all(byWine);
  // With no "in" said, a place's name can stand beside the wine's: "Nebbiolo cellar".
  const beside = placeTokens.length > 0 ? groups.filter((group) => wineTokens.length > 0 && fieldMatchesTokens(group.wine, wineTokens) && namesPlaceItself(group.wine, placeTokens))
    : groups.filter((group) => fieldMatchesTokens(`${group.wine} ${group.place}`, wineTokens));
  if (beside.length > 0) return all(beside);
  return all(groups.filter((group) => fieldStartsTokens(group.wine, wineTokens) && fieldStartsTokens(group.place, placeTokens)), true);
}

export function extractCountCandidates(groups: readonly StockGroup[], unit: "sealed" | "ml"): CountCandidate[] {
  const seen = new Set<string>();
  const out: CountCandidate[] = [];
  for (const group of groups) {
    for (const ref of group.evidenceIds) {
      if (unit === "sealed") {
        const lot = LOT_REF.exec(ref);
        if (!lot) continue;
        const lotId = lot[1].toLowerCase();
        const custodyLocationId = lot[2].toLowerCase();
        const key = `s:${lotId}@${custodyLocationId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind: "sealed", lotId, custodyLocationId, group });
      } else {
        const bottle = BOTTLE_REF.exec(ref);
        if (!bottle) continue;
        const bottleId = bottle[1].toLowerCase();
        const key = `b:${bottleId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind: "bottle", bottleId, group });
      }
    }
  }
  return out;
}
