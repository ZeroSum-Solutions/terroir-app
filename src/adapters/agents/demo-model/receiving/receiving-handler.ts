import { z } from "zod";

import { RECEIVE_CAPABILITIES } from "@/domains/agents/conversation/propose-step";
import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { PACKAGE_KINDS, type CatalogSearchInput, type CatalogSearchOutput } from "@/domains/agents/tools/catalog-search";
import { readCurrentTurn } from "../current-turn";
import { fitsWords } from "../follow-up/words";

export const CATALOG_TOOL_NAME = "catalog_search" as const;
export const CATALOG_CALL_ID = "guided-catalog-1" as const;
export const DEFAULT_RECEIVE_SOURCE_REF = "Ask Terroir";

const MAX_PACKAGE_COUNT = 2_147_483_647;
const RECEIVE_REQUIRED_CAPABILITIES = [...RECEIVE_CAPABILITIES["receive.commit"], "can_view_catalog"] as const;

const CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  can_receive: "Receiving",
  can_view_catalog: "Looking up wines",
};

const PLURAL_KIND: Readonly<Record<string, string>> = { bottle: "bottles", can: "cans", keg: "kegs", bag_in_box: "boxes" };

export type ReceivingUnit = "bottle" | "case";
export type ReceivingPackageKind = (typeof PACKAGE_KINDS)[number];

export type ReceivingIntentDraft = {
  kind: "receive";
  quantity: number;
  rawQuantity: string;
  unit: ReceivingUnit;
  wineQuery: string;
  vintage?: number | "NV";
  volumeMl?: number;
  packageKind?: ReceivingPackageKind;
  sourceRef?: string;
  rawQuery: string;
  /** Set when the words were gathered over several messages, in answer to a question about which wine it was. */
  answered?: true;
};

const catalogWineSchema = z.object({
  approvalId: z.string(),
  packageId: z.string(),
  wineId: z.string(),
  wine: z.string(),
  packageKind: z.string(),
  volumeMl: z.number().int().positive(),
  vintage: z.union([z.number().int(), z.literal("NV"), z.literal("unknown")]),
});

export const catalogDataSchema = z.object({
  asOf: z.string(),
  match: z.enum(["all", "close", "partial", "none"]),
  wines: z.array(catalogWineSchema),
  matched: z.number().int().min(0),
  approvedPackages: z.number().int().min(0),
});

const RECEIVE_PATTERN = /^\s*(?:(?:please|can\s+you|could\s+you|let'?s|i|we)\s+)?(?:receive[ds]?|receiving|log\s+(?:a\s+)?(?:receipt|delivery)\s+of)\s+(-?\d+(?:\.\d+)?)\s*(?:(bottles?|btls?|cases?|cs|packages?|pkgs?|cans?|kegs?|bag[\s_-]*in[\s_-]*box(?:es)?)\b)?\s*(?:of\s+)?(.+?)\s*$/i;
const SOURCE_REF_PATTERN = /\b(?:ref|reference|invoice|inv|delivery|purchase\s+order|po)\b(?:\s*[:#]\s*|\s+)([a-z0-9][a-z0-9._/-]{0,63})\b/i;
const ML_PATTERN = /\b(\d{2,5})\s*ml\b/i;
const CL_PATTERN = /\b(\d{2,4})\s*cl\b/i;
const MAGNUM_PATTERN = /\bmagnums?\b/i;
const VINTAGE_YEAR_PATTERN = /\b(1[89]\d{2}|2[01]\d{2}|2200)\b/;
const NV_PATTERN = /\bNV\b/i;

export function parseUnitToken(rawUnit: string | undefined): { unit: ReceivingUnit; packageKind?: ReceivingPackageKind } {
  const token = rawUnit?.toLowerCase().replace(/[\s-]+/g, "_");
  if (!token) return { unit: "bottle" };
  if (token === "case" || token === "cases" || token === "cs") return { unit: "case" };
  if (token.startsWith("bottle") || token.startsWith("btl")) return { unit: "bottle", packageKind: "bottle" };
  if (token.startsWith("can")) return { unit: "bottle", packageKind: "can" };
  if (token.startsWith("keg")) return { unit: "bottle", packageKind: "keg" };
  return token.startsWith("bag") ? { unit: "bottle", packageKind: "bag_in_box" } : { unit: "bottle" };
}

function stripMatch(text: string, match: RegExpExecArray): string {
  return `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.trim();
}

export type WineDetails = Pick<ReceivingIntentDraft, "wineQuery" | "vintage" | "volumeMl" | "sourceRef">;

/** Takes the vintage, size and delivery reference out of the words; what is left names the wine. */
export function parseWineDetails(text: string): WineDetails {
  let rest = text.replace(/[?!.,;]+$/g, "").trim();

  const refMatch = SOURCE_REF_PATTERN.exec(rest);
  const sourceRef = refMatch ? refMatch[1].trim() : undefined;
  if (refMatch) rest = stripMatch(rest, refMatch);

  let volumeMl: number | undefined;
  const mlMatch = ML_PATTERN.exec(rest);
  const clMatch = !mlMatch ? CL_PATTERN.exec(rest) : null;
  if (mlMatch) { volumeMl = Number(mlMatch[1]); rest = stripMatch(rest, mlMatch); }
  else if (clMatch) { volumeMl = Number(clMatch[1]) * 10; rest = stripMatch(rest, clMatch); }
  else if (MAGNUM_PATTERN.test(rest)) { volumeMl = 1500; rest = rest.replace(MAGNUM_PATTERN, " ").trim(); }

  let vintage: number | "NV" | undefined;
  const yearMatch = VINTAGE_YEAR_PATTERN.exec(rest);
  if (yearMatch) { vintage = Number(yearMatch[1]); rest = stripMatch(rest, yearMatch); }
  else if (NV_PATTERN.test(rest)) { vintage = "NV"; rest = rest.replace(NV_PATTERN, " ").trim(); }

  const wineQuery = rest.replace(/\s+/g, " ").replace(/^of\s+/i, "").trim();
  return {
    wineQuery,
    ...(vintage !== undefined ? { vintage } : {}),
    ...(volumeMl !== undefined && volumeMl > 0 && volumeMl <= 100_000 ? { volumeMl } : {}),
    ...(sourceRef ? { sourceRef } : {}),
  };
}

/** Pure detector and parser for guided receiving requests (bottles, packages, or cases). */
export function parseReceivingIntent(raw: string): ReceivingIntentDraft | null {
  const trimmed = raw.trim();
  const match = RECEIVE_PATTERN.exec(trimmed);
  if (!match) return null;

  const rawQuantity = match[1];
  const { unit, packageKind } = parseUnitToken(match[2]);
  const details = parseWineDetails(match[3]);
  if (!details.wineQuery) return null;

  return {
    kind: "receive", quantity: Number(rawQuantity), rawQuantity, unit, rawQuery: trimmed, ...details,
    ...(packageKind ? { packageKind } : {}),
  };
}

function missingReceiveCapabilities(capabilities: readonly string[]): string[] {
  const held = new Set(capabilities);
  return RECEIVE_REQUIRED_CAPABILITIES.filter((capability) => !held.has(capability));
}

function missingPermissionText(missing: readonly string[]): string {
  const labels = missing.map((capability) => CAPABILITY_LABELS[capability] ?? capability);
  const subject = labels.length === 1
    ? `${labels[0]} is`
    : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)!.toLowerCase()} are`;
  return `${subject} not assigned to you here, so a delivery can’t be prepared. Ask the restaurant’s owner if you need it.`;
}

function catalogSearchInput(intent: ReceivingIntentDraft): CatalogSearchInput {
  return {
    query: intent.wineQuery,
    ...(intent.vintage !== undefined ? { vintage: intent.vintage } : {}),
    ...(intent.volumeMl !== undefined ? { volumeMl: intent.volumeMl } : {}),
    ...(intent.packageKind ? { packageKind: intent.packageKind } : {}),
  };
}

function fieldDisagrees(intent: ReceivingIntentDraft, wine: CatalogSearchOutput["wines"][number]): boolean {
  if (intent.vintage !== undefined && wine.vintage !== "unknown" && wine.vintage !== intent.vintage) return true;
  if (intent.volumeMl !== undefined && wine.volumeMl !== intent.volumeMl) return true;
  if (intent.packageKind !== undefined && wine.packageKind !== intent.packageKind) return true;
  return false;
}

/** Two-step deterministic receiving handler: catalog_search first, then receive.commit proposal. */
export function handleReceivingStep(input: ModelInput, intent: ReceivingIntentDraft): ModelStep {
  const catalog = readCurrentTurn(input.messages, CATALOG_TOOL_NAME, catalogDataSchema);
  const hasTool = input.tools.some((tool) => tool.name === CATALOG_TOOL_NAME);

  if (catalog.status === "none") {
    if (!hasTool) {
      const missing = missingReceiveCapabilities(input.context.actor.capabilities);
      return { kind: "say", text: missingPermissionText(missing.length > 0 ? missing : ["can_view_catalog"]) };
    }
    return { kind: "tool", callId: CATALOG_CALL_ID, name: CATALOG_TOOL_NAME, input: catalogSearchInput(intent) };
  }

  const missing = missingReceiveCapabilities(input.context.actor.capabilities);
  if (missing.length > 0) return { kind: "say", text: missingPermissionText(missing) };
  if (catalog.status === "refused") {
    return { kind: "say", text: "The wine list couldn’t be read, so no delivery was prepared." };
  }
  if (catalog.status === "error") {
    return { kind: "say", text: "The wine list couldn’t be read just now, so no delivery was prepared. Try again in a moment." };
  }
  if (!Number.isInteger(intent.quantity) || intent.quantity < 1 || intent.quantity > MAX_PACKAGE_COUNT) {
    return { kind: "say", text: "Say how many arrived as a whole number, 1 or more. No delivery was prepared." };
  }

  const { wines, matched, match } = catalog.output;
  if (wines.length === 0) {
    return { kind: "say", text: `Nothing on your wine list matches “${intent.wineQuery}”, so no delivery was prepared. Check the name or vintage, or add the wine to your list first.` };
  }
  const list = (shown: typeof wines) => shown.slice(0, 6).map((item) => `- ${item.wine}`).join("\n");
  if (catalog.truncated || matched > wines.length) {
    return { kind: "say", text: `${matched} wines match that. Which one arrived? Answer with more of its name, its vintage or its size:\n${list(wines)}` };
  }
  // The search keeps every wine whose whole name is among the words, so "Alpha Reserve" still brings back
  // Beta's "Reserve". Once a person has answered, the one wine that holds everything they said is theirs.
  const fitting = intent.answered ? wines.filter((item) => fitsWords(item.wine, intent.wineQuery) && !fieldDisagrees(intent, item)) : [];
  if (wines.length > 1 && fitting.length !== 1) {
    const open = fitting.length > 0 ? fitting : wines;
    const more = open.length > 6 ? `\n${open.length - 6} more ${open.length === 7 ? "isn’t" : "aren’t"} shown.` : "";
    const lead = intent.answered && fitting.length === 0 ? "Nothing there fits that answer." : `More than one wine matches “${intent.wineQuery}”.`;
    return { kind: "say", text: `${lead} Which one arrived? Answer with more of its name, its vintage or its size:\n${list(open)}${more}` };
  }

  const target = fitting[0] ?? wines[0];
  if (fieldDisagrees(intent, target)) {
    return { kind: "say", text: `The closest wine on your list is ${target.wine}, but its vintage, size or container differs from what you said. Say it again with the exact wine to go ahead.` };
  }
  if (match !== "close" && fitting.length === 0) {
    return { kind: "say", text: `The closest wine on your list is ${target.wine}, which only partly matches “${intent.wineQuery}”. Say it again with the exact wine to go ahead.` };
  }
  if (intent.unit === "case") {
    return { kind: "say", text: `Cases hold different numbers, so say how many ${PLURAL_KIND[target.packageKind] ?? "of them"} arrived. The wine is ${target.wine}.` };
  }

  return {
    kind: "propose",
    intent: {
      kind: "receive.commit",
      approvalId: target.approvalId,
      packageId: target.packageId,
      packageCount: String(intent.quantity),
      sourceRef: intent.sourceRef ?? DEFAULT_RECEIVE_SOURCE_REF,
    },
  };
}
