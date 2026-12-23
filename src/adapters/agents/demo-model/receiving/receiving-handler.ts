import { z } from "zod";

import { RECEIVE_CAPABILITIES } from "@/domains/agents/conversation/propose-step";
import type { ModelInput, ModelStep } from "@/domains/agents/model";
import type { CatalogSearchInput, CatalogSearchOutput } from "@/domains/agents/tools/catalog-search";
import { readCurrentTurn } from "../current-turn";
import { identifies, phraseWords, type Answer } from "../follow-up/answer";
import { choose, pinned, type Choice, type FollowUp } from "../follow-up/choose";
import { foldWords, holdsDigits, parseOption, wineWithKind, wordsOf } from "../follow-up/options";
import { CASES, CONFIRM_WHY, RECEIVE_AMOUNT, UNUSED, type ConfirmWhy } from "../follow-up/questions";
import type { ReceivingIntentDraft } from "./parse-receiving";
import { dayRefused, otherDay, placeIn, placeRefused, unreadPlace } from "./place";
import { isPartNote, SEVERAL } from "./said-amount";
import { fitsName, yearForNumber } from "./same-name";

export * from "./parse-receiving";

export const CATALOG_TOOL_NAME = "catalog_search" as const;
export const CATALOG_CALL_ID = "guided-catalog-1" as const;
export const DEFAULT_RECEIVE_SOURCE_REF = "Ask Terroir";

const MAX_OPTIONS = 6;
/** A received lot over this can be neither set up for service nor counted exactly, so it is recorded in parts. */
const MAX_PACKAGE_COUNT = 1_000;
const RECEIVE_REQUIRED_CAPABILITIES = [...RECEIVE_CAPABILITIES["receive.commit"], "can_view_catalog"] as const;

const CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  can_receive: "Receiving",
  can_view_catalog: "Looking up wines",
};

export const PLURAL_KIND: Readonly<Record<string, string>> = { bottle: "bottles", can: "cans", keg: "kegs", bag_in_box: "boxes" };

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

/** Whether an answer gives the wine's own name whole. A vintage or a size alone picks no name. */
function givesName(answer: Answer, wine: Wine): boolean {
  if (answer.label !== undefined) return true;
  const own = wine.wine.split(" · ").slice(1).filter((part) => !/^(?:\d{4}|NV|vintage unknown|\d+ ml)$/.test(part)).join(" ");
  return fitsName(phraseWords(answer), own);
}

/** The producer and the wine, without the vintage and size: those never make up for a number in the name. */
const nameOf = (wine: Wine) => parseOption(wine.wine).name.join(" ");
const fitsWine = (wine: Wine, said: string) => fitsName(nameOf(wine), said);

/** Whether the name that was said is not in the wine's own. A close match may be a spelling slip or another wine ("Pinot", Pinotage), so it counts only once its line was shown and picked by its whole name. */
function isPartial({ wineQuery, vintage, rawQuery }: ReceivingIntentDraft, wine: Wine, match: CatalogSearchOutput["match"], followUp?: FollowUp): boolean {
  const known = [wineQuery, ...(followUp ? [...followUp.earlier, ...(followUp.answer ? [followUp.answer] : [])].map(phraseWords) : [])].join(" ");
  if (fitsWine(wine, wineQuery) && !(typeof vintage === "number" && yearForNumber(nameOf(wine), rawQuery, vintage, known))) return false;
  const picked = followUp?.answer && givesName(followUp.answer, wine) && !pinned(followUp) && followUp.listed.some((option) => option.label === labelOf(wine));
  return match !== "close" || !picked;
}

/** Whether a number is in the wine's own name, or is its size: "19 Crimes", "750 Chablis". */
const namesNumber = (wine: Wine, number: string) => foldWords(wine.wine.replace(/ · \d+ ml$/, "")).some((word) => holdsDigits(word, number));
const holdsNumber = (wine: Wine, number: string) => wine.volumeMl === Number(number) || namesNumber(wine, number);

/** The words as they stand once a number said first turned out not to be the amount: then it is part of the name or the size. */
function withLeadNumber(intent: ReceivingIntentDraft, wines: readonly Wine[]): ReceivingIntentDraft {
  const { leadNumber: number, rawQuantity, wineQuery } = intent;
  if (number === undefined || number === rawQuantity) return intent;
  if (wines.some((wine) => namesNumber(wine, number))) return { ...intent, wineQuery: `${number} ${wineQuery}` };
  return intent.volumeMl === undefined && wines.some((wine) => wine.volumeMl === Number(number)) ? { ...intent, volumeMl: Number(number) } : intent;
}

/** "Chablis and Merlot": two parts that each name a wine of their own, when no one wine has both. */
function namesTwo(wineQuery: string, wines: readonly Wine[]): boolean {
  const parts = wineQuery.split(/\s*(?:[,;&]|\b(?:and|plus)\b)\s*/i).map((part) => part.replace(/^\d{1,3}\s+(?=\p{L})/u, ""));
  if (parts.length < 2 || wines.some((wine) => fitsWine(wine, wineQuery))) return false;
  const fitting = parts.map((part) => wines.filter((wine) => fitsWine(wine, part))).filter((found) => found.length > 0);
  return fitting.some((found, index) => fitting.slice(index + 1).some((other) => !found.some((wine) => other.includes(wine))));
}

/** "6 magnum Red" may be Red in magnums or a wine called Magnum Red. "Magnums" and a size in ml are only ever a size. */
const SAYS_SIZE = /\bmagnums\b|\d\s*(?:ml|cl|l|lit(?:er|re)s?)\b/i;
const mayBeMagnumName = ({ volumeMl, rawQuery, wineQuery }: ReceivingIntentDraft, wine: Wine) =>
  volumeMl === 1500 && wine.volumeMl !== 1500 && !SAYS_SIZE.test(rawQuery) && foldWords(nameOf(wine)).includes("magnum") && fitsWine(wine, `magnum ${wineQuery}`);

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
  // The search lists every wine of that name. The vintage, size or container said rules out the ones that hold another.
  const agreeing = wines.filter((wine) => !fieldDisagrees(intent, wine));
  const named = wines.filter((wine) => fitsWine(wine, intent.wineQuery));
  const magnums = followUp ? [] : wines.filter((wine) => mayBeMagnumName(intent, wine) && !fieldDisagrees({ ...intent, volumeMl: undefined }, wine));
  const rows = agreeing.some((wine) => named.includes(wine)) ? [...agreeing, ...magnums] : magnums.length > 0 ? magnums : named.length > 0 ? named : [...wines];
  const choice: Choice<Wine> = followUp ? choose(wines, (wine) => parseOption(labelOf(wine)), followUp)
    : rows.length === 1 ? { kind: "one", row: rows[0], sure: false } : { kind: "which", rows, lead: "which" };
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
    return { ask: answered || magnums.includes(target) ? confirm(magnums.includes(target) ? "magnum" : "differs", target) : { kind: "say", text: `The closest wine on your list is ${labelOf(target)}, but its vintage, size or container differs from what you said. Say it again with the exact wine to go ahead.` } };
  }
  if (isPartial(intent, target, match, followUp)) {
    return { ask: answered || match === "close" ? confirm("partial", target)
      : { kind: "say", text: `The closest wine on your list is ${labelOf(target)}, which only partly matches “${intent.wineQuery}”. Say it again with the exact wine to go ahead.` } };
  }
  if (intent.vintage !== undefined && target.vintage === "unknown") return { ask: confirm("unrecorded", target) };
  return { target };
}

export type ReceivingFollowUp = Answered & { /** Said when words the last reply did not show turn out to name no wine. */ stray?: ModelStep };

/** What stops the request before the wine list is needed. */
function refusalOf({ refusal, oddSize }: ReceivingIntentDraft): string | undefined {
  return refusal ?? (oddSize === undefined ? undefined : `No wine comes in a size of “${oddSize}”, so no delivery was prepared. Say it again with the right size, such as “Receive 6 bottles of Nebbiolo 750 ml”.`);
}

/** Two-step deterministic receiving handler: catalog_search first, then receive.commit proposal. */
export function handleReceivingStep(input: ModelInput, said: ReceivingIntentDraft, { followUp: given, repeated, stray }: ReceivingFollowUp = {}): ModelStep {
  // An amount asked for before any wine was named leaves the request as it first was.
  const followUp = given && given.listed.length === 0 && given.answer === null && given.earlier.length === 0 ? undefined : given;
  const catalog = readCurrentTurn(input.messages, CATALOG_TOOL_NAME, catalogDataSchema);
  const hasTool = input.tools.some((tool) => tool.name === CATALOG_TOOL_NAME);
  const missing = missingReceiveCapabilities(input.context.actor.capabilities);
  const refusal = refusalOf(said);

  if (catalog.status === "none") {
    if (!hasTool) return { kind: "say", text: missingPermissionText(missing.length > 0 ? missing : ["can_view_catalog"]) };
    if (refusal !== undefined && missing.length === 0) return { kind: "say", text: refusal };
    return { kind: "tool", callId: CATALOG_CALL_ID, name: CATALOG_TOOL_NAME, input: catalogSearchInput(said, followUp) };
  }

  if (missing.length > 0) return { kind: "say", text: missingPermissionText(missing) };
  if (catalog.status === "refused") {
    return { kind: "say", text: "The wine list couldn’t be read, so no delivery was prepared." };
  }
  if (catalog.status === "error") {
    return { kind: "say", text: "The wine list couldn’t be read just now, so no delivery was prepared. Try again in a moment." };
  }
  if (refusal !== undefined) return { kind: "say", text: refusal };

  const { wines, matched, match } = catalog.output;
  const intent = withLeadNumber(said, wines);
  const words = followUp?.answer ? phraseWords(followUp.answer) : intent.wineQuery;
  if (stray && match !== "close" && !wines.some((wine) => fitsWine(wine, words))) return stray;
  const names = wines.map((wine) => foldWords(wine.wine));
  const place = placeIn(intent.wineQuery, names), day = otherDay(intent.wineQuery, names);
  if (place !== undefined) return { kind: "say", text: placeRefused(place) };
  if (day !== undefined) return { kind: "say", text: dayRefused(day) };
  const unlisted = unreadPlace(intent.wineQuery, wines.map(nameOf));
  if (unlisted !== undefined) return { kind: "say", text: placeRefused(unlisted) };
  if ((intent.several && !wines.some((wine) => fitsWine(wine, intent.wineQuery))) || namesTwo(intent.wineQuery, wines)) return { kind: "say", text: SEVERAL };

  const cut = catalog.truncated || matched > wines.length;
  const settled = wines.length > 0 && !cut ? settle(intent, catalog.output, { followUp, repeated }) : null;
  const only = settled && "target" in settled ? settled.target : undefined;
  // Every wine the search found is asked, also one its vintage or size rules out: "19 Crimes Red 2020" may be a 19 Crimes that isn't on the list.
  const holders = intent.bareNumber ? wines.filter((wine) => holdsNumber(wine, intent.rawQuantity)) : [];
  // A search narrowed by an answer may have left out the wine that holds it.
  const inDoubt = holders.length > 0 || (intent.bareNumber === true && followUp?.cut === true && only !== undefined);
  if (!Number.isInteger(intent.quantity) || intent.quantity < 1 || intent.quantity > MAX_PACKAGE_COUNT || (inDoubt && !cut)) {
    const range = intent.quantity > MAX_PACKAGE_COUNT ? "from 1 to 1,000. A bigger delivery is recorded in parts" : "1 or more";
    // When the number may name another wine, which one arrived is still open, so none is shown.
    const shown = only && (holders.length === 0 || holders.includes(only)) ? ` The wine is:${listOf([only])}` : "";
    const note = intent.note ?? (inDoubt ? isPartNote(intent.rawQuantity, PLURAL_KIND[only?.packageKind ?? "bottle"] ?? "bottles") : undefined);
    return { kind: "say", text: `${RECEIVE_AMOUNT}, ${range}. No delivery was prepared.${note ? ` ${note}` : ""}${shown}` };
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
    return { kind: "say", text: `${CASES} ${PLURAL_KIND[target.packageKind] ?? "of them"} arrived. The wine is:${listOf([target])}${intent.note ? `\n${intent.note}` : ""}` };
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
