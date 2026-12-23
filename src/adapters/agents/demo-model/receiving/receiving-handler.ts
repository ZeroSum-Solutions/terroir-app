import { z } from "zod";

import { RECEIVE_CAPABILITIES } from "@/domains/agents/conversation/propose-step";
import type { ModelInput, ModelStep } from "@/domains/agents/model";
import { PACKAGE_KINDS, type CatalogSearchInput, type CatalogSearchOutput } from "@/domains/agents/tools/catalog-search";
import { readCurrentTurn } from "../current-turn";
import { identifies, phraseWords } from "../follow-up/answer";
import { choose, pinned, type Choice, type FollowUp } from "../follow-up/choose";
import { parseOption, wineWithKind, wordsOf } from "../follow-up/options";
import { CASES, CONFIRM_WHY, RECEIVE_AMOUNT, UNUSED, type ConfirmWhy } from "../follow-up/questions";
import { fitsWords } from "../follow-up/words";

export const CATALOG_TOOL_NAME = "catalog_search" as const;
export const CATALOG_CALL_ID = "guided-catalog-1" as const;
export const DEFAULT_RECEIVE_SOURCE_REF = "Ask Terroir";

const MAX_OPTIONS = 6;
const MAX_PACKAGE_COUNT = 2_147_483_647;
const RECEIVE_REQUIRED_CAPABILITIES = [...RECEIVE_CAPABILITIES["receive.commit"], "can_view_catalog"] as const;

const CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  can_receive: "Receiving",
  can_view_catalog: "Looking up wines",
};

export const PLURAL_KIND: Readonly<Record<string, string>> = { bottle: "bottles", can: "cans", keg: "kegs", bag_in_box: "boxes" };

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
  /** The container an answer named. It is held against the wine that is picked; the search stays as it was. */
  container?: ReceivingPackageKind;
  sourceRef?: string;
  rawQuery: string;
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

const RECEIVE_PATTERN = /^\s*(?:(?:please|can\s+you|could\s+you|let'?s|(?:i|we)(?:['’]ve|\s+have)?)\s+)?(?:(?:just|only)\s+)?(?:receive[ds]?|receiving|log\s+(?:a\s+)?(?:receipt|delivery)\s+of)\s+(-?\d+(?:\.\d+)?)(?![\d.])\s*(?:(bottles?|btls?|cases?|cs|packages?|pkgs?|cans?|kegs?|bag[\s_-]*in[\s_-]*box(?:es)?)\b)?\s*(?:of\s+)?(.+?)\s*$/i;
const SOURCE_REF_PATTERN = /\b(?:ref|reference|invoice|inv|delivery|purchase\s+order|po)\b(?:\s*[:#]\s*|\s+)([a-z0-9][a-z0-9._/-]{0,63})\b/i;
/** "Special Delivery 2020" and "Special Delivery Red" are wines: after "delivery" only a code with a digit that is no year is a reference. */
const NAMED_DELIVERY = /\bdelivery\s+(?:(?:1[89]|2[01])\d{2}\b|(?![a-z0-9._/-]*\d))/i;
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

/** Takes the vintage, size and, when a delivery is recorded, its reference out of the words; what is left names the wine. */
export function parseWineDetails(text: string, hasRef = true): WineDetails {
  let rest = text.replace(/[?!.,;]+$/g, "").trim();

  const found = hasRef ? SOURCE_REF_PATTERN.exec(rest) : null;
  const refMatch = found && !NAMED_DELIVERY.test(found[0]) ? found : null;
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

export function missingReceiveCapabilities(capabilities: readonly string[]): string[] {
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

/** The search for this turn. An answer adds its own words only where the last list was cut; else the same search is run again. */
function catalogSearchInput(intent: ReceivingIntentDraft, followUp?: FollowUp): CatalogSearchInput {
  const line = followUp && pinned(followUp);
  let details: Pick<ReceivingIntentDraft, "wineQuery" | "vintage" | "volumeMl" | "packageKind"> = line ? wordsOf(line) : intent;
  if (!line && followUp?.cut) {
    for (const said of [...followUp.earlier, ...(followUp.answer ? [followUp.answer] : [])]) {
      const year = said.vintages.filter((value) => value !== "unknown").at(-1);
      details = {
        ...details, wineQuery: [...new Set([details.wineQuery, ...said.phrases.flat()])].join(" "),
        ...(year === undefined ? {} : { vintage: year === "nv" ? "NV" as const : Number(year) }),
        ...(said.volumeMl === undefined ? {} : { volumeMl: said.volumeMl }), ...(said.kind === undefined ? {} : { packageKind: said.kind }),
      };
    }
  }
  return {
    query: details.wineQuery,
    ...(details.vintage !== undefined ? { vintage: details.vintage } : {}),
    ...(details.volumeMl !== undefined ? { volumeMl: details.volumeMl } : {}),
    ...(details.packageKind ? { packageKind: details.packageKind } : {}),
  };
}

type Wine = CatalogSearchOutput["wines"][number];

function fieldDisagrees(intent: ReceivingIntentDraft, wine: Wine): boolean {
  if (intent.vintage !== undefined && wine.vintage !== "unknown" && wine.vintage !== intent.vintage) return true;
  if (intent.volumeMl !== undefined && wine.volumeMl !== intent.volumeMl) return true;
  const kind = intent.container ?? intent.packageKind;
  return kind !== undefined && wine.packageKind !== kind;
}

/** Whether the name that was said is not in the wine's own. A close match may be a spelling slip, but one line looked up again always comes back close. */
const isPartial = ({ wineQuery }: ReceivingIntentDraft, wine: Wine, match: CatalogSearchOutput["match"], followUp?: FollowUp) =>
  !fitsWords(wine.wine, wineQuery) && (match !== "close" || (followUp !== undefined && pinned(followUp) !== undefined));

const labelOf = (wine: Wine) => wineWithKind(wine.wine, wine.packageKind);
const listOf = (wines: readonly Wine[]) => wines.slice(0, MAX_OPTIONS).map((wine) => `\n- ${labelOf(wine)}`).join("");
const HINT = "Which one arrived? Answer with more of its name, its vintage or its size:";

const confirm = (why: ConfirmWhy, wine: Wine): ModelStep =>
  ({ kind: "say", text: `${CONFIRM_WHY[why]} Is it the one that arrived? Say yes, or say which one it was:${listOf([wine])}` });

type Answered = {
  followUp?: FollowUp;
  /** The wine was said over again. `declined`: the line shown before it, when that was said no to. */
  repeated?: { declined?: string };
};

/** One wine this turn's list settles on, or the question to ask instead. */
function settle(intent: ReceivingIntentDraft, { wines, match }: CatalogSearchOutput, { followUp, repeated }: Answered): { target: Wine } | { ask: ModelStep } {
  const choice: Choice<Wine> = followUp ? choose(wines, (wine) => parseOption(labelOf(wine)), followUp)
    : wines.length === 1 ? { kind: "one", row: wines[0], sure: false } : { kind: "which", rows: [...wines], lead: "which" };
  if (choice.kind === "none") return { ask: { kind: "say", text: `Nothing else on your wine list matches “${intent.wineQuery}”, so no delivery was prepared. Check the name or vintage, or add the wine to your list first.` } };
  if (choice.kind === "which") {
    const left = choice.rows.length - MAX_OPTIONS;
    const more = left > 0 ? `\n${left} more ${left === 1 ? "isn’t" : "aren’t"} shown.` : "";
    const lead = choice.lead !== "which" ? UNUSED[choice.lead]
      : choice.rows.every((wine) => isPartial(intent, wine, match, followUp)) ? `Nothing on your wine list matches “${intent.wineQuery}” exactly. These are the closest.`
        : `More than one wine matches “${intent.wineQuery}”.`;
    return { ask: { kind: "say", text: `${lead} ${HINT}${listOf(choice.rows)}${more}` } };
  }
  const target = choice.row;
  if (choice.kind === "confirm") return { ask: confirm(choice.why, target) };
  if (choice.sure) return { target };
  if (repeated?.declined === labelOf(target)) return { ask: confirm("refused", target) };
  const answered = followUp !== undefined || repeated !== undefined;
  if (fieldDisagrees(intent, target)) {
    return { ask: answered ? confirm("differs", target) : { kind: "say", text: `The closest wine on your list is ${labelOf(target)}, but its vintage, size or container differs from what you said. Say it again with the exact wine to go ahead.` } };
  }
  if (answered ? isPartial(intent, target, match, followUp) : match !== "close") {
    return { ask: answered ? confirm("partial", target)
      : { kind: "say", text: `The closest wine on your list is ${labelOf(target)}, which only partly matches “${intent.wineQuery}”. Say it again with the exact wine to go ahead.` } };
  }
  if (intent.vintage !== undefined && target.vintage === "unknown") return { ask: confirm("unrecorded", target) };
  return { target };
}

export type ReceivingFollowUp = Answered & { /** Said when words the last reply did not show turn out to name no wine. */ stray?: ModelStep };

/** Two-step deterministic receiving handler: catalog_search first, then receive.commit proposal. */
export function handleReceivingStep(input: ModelInput, intent: ReceivingIntentDraft, { followUp: given, repeated, stray }: ReceivingFollowUp = {}): ModelStep {
  // An amount asked for before any wine was named leaves the request as it first was.
  const followUp = given && given.listed.length === 0 && given.answer === null && given.earlier.length === 0 ? undefined : given;
  const catalog = readCurrentTurn(input.messages, CATALOG_TOOL_NAME, catalogDataSchema);
  const hasTool = input.tools.some((tool) => tool.name === CATALOG_TOOL_NAME);

  if (catalog.status === "none") {
    if (!hasTool) {
      const missing = missingReceiveCapabilities(input.context.actor.capabilities);
      return { kind: "say", text: missingPermissionText(missing.length > 0 ? missing : ["can_view_catalog"]) };
    }
    return { kind: "tool", callId: CATALOG_CALL_ID, name: CATALOG_TOOL_NAME, input: catalogSearchInput(intent, followUp) };
  }

  const missing = missingReceiveCapabilities(input.context.actor.capabilities);
  if (missing.length > 0) return { kind: "say", text: missingPermissionText(missing) };
  if (catalog.status === "refused") {
    return { kind: "say", text: "The wine list couldn’t be read, so no delivery was prepared." };
  }
  if (catalog.status === "error") {
    return { kind: "say", text: "The wine list couldn’t be read just now, so no delivery was prepared. Try again in a moment." };
  }

  const { wines, matched, match } = catalog.output;
  const words = followUp?.answer ? phraseWords(followUp.answer) : intent.wineQuery;
  if (stray && match !== "close" && !wines.some((wine) => fitsWords(wine.wine, words))) return stray;
  const cut = catalog.truncated || matched > wines.length;
  const settled = wines.length > 0 && !cut ? settle(intent, catalog.output, { followUp, repeated }) : null;

  if (!Number.isInteger(intent.quantity) || intent.quantity < 1 || intent.quantity > MAX_PACKAGE_COUNT) {
    const named = settled && "target" in settled ? ` The wine is:${listOf([settled.target])}` : "";
    return { kind: "say", text: `${RECEIVE_AMOUNT}, 1 or more. No delivery was prepared.${named}` };
  }
  if (wines.length === 0) {
    return { kind: "say", text: `Nothing on your wine list matches “${intent.wineQuery}”, so no delivery was prepared. Check the name or vintage, or add the wine to your list first.` };
  }
  if (!settled && followUp?.matched !== undefined && followUp.answer && identifies(followUp.answer) && matched >= followUp.matched) {
    // The answer left the list as long as it was, so asking the same again would never end.
    return { kind: "say", text: `${matched} wines still match, too many to tell apart here. No delivery was prepared. Record this one on the Receive page.` };
  }
  if (!settled) return { kind: "say", text: `${matched} wines match that. ${HINT}${listOf(wines)}` };
  if ("ask" in settled) return settled.ask;
  const { target } = settled;
  if (intent.unit === "case") {
    return { kind: "say", text: `${CASES} ${PLURAL_KIND[target.packageKind] ?? "of them"} arrived. The wine is:${listOf([target])}` };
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
