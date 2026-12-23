import { z } from "zod";

import { RECEIVE_CAPABILITIES } from "@/domains/agents/conversation/propose-step";
import type { ModelInput, ModelStep } from "@/domains/agents/model";
import type { CatalogSearchInput, CatalogSearchOutput } from "@/domains/agents/tools/catalog-search";
import { readCurrentTurn } from "../current-turn";
import { parseOption, wineWithKind, type Option } from "../follow-up/options";
import { CASES, listed, RECEIVE_AMOUNT, WHICH_HINT } from "../follow-up/questions";
import { amountOf, amountRefused, quoted, settle, type Asked } from "../said/settle";
import { isYear, type Token } from "../said/tokens";
import { nameWordsIn } from "../said/unused";
import { REFERENCE_UNCLEAR } from "./reference";

export const CATALOG_TOOL_NAME = "catalog_search" as const;
export const CATALOG_CALL_ID = "guided-catalog-1" as const;
export const DEFAULT_RECEIVE_SOURCE_REF = "Ask Terroir";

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

/** A search of the wine list. It only finds candidates: all that was said is then held against each. */
export function catalogSearchInput(tokens: readonly Token[]): CatalogSearchInput {
  const year = tokens.find(({ kind, text }) => kind === "number" && isYear(text)), size = tokens.find(({ kind }) => kind === "size");
  const query = nameWordsIn(tokens).join(" ");
  return { ...(query ? { query } : {}), ...(year ? { vintage: Number(year.text) } : {}), ...(size ? { volumeMl: Number(size.text) } : {}) };
}

type Wine = CatalogSearchOutput["wines"][number];
/** Every delivery goes to one place, so that is the only one that can be said. */
const optionOf = (wine: Wine): Option => ({ ...parseOption(wineWithKind(wine.wine, wine.packageKind)), place: ["venue", "stock"] });

const AGAIN = "Say the whole delivery again, one wine at a time, such as “Receive 6 bottles of Nebbiolo, ref INV-42”.";
const say = (text: string): ModelStep => ({ kind: "say", text });

/** Two-step deterministic receiving handler: catalog_search first, then receive.commit proposal. */
export function handleReceivingStep(input: ModelInput, asked: Asked): ModelStep {
  const catalog = readCurrentTurn(input.messages, CATALOG_TOOL_NAME, catalogDataSchema);
  const missing = missingReceiveCapabilities(input.context.actor.capabilities), { statement } = asked;

  if (catalog.status === "none") {
    if (!input.tools.some((tool) => tool.name === CATALOG_TOOL_NAME)) return say(missingPermissionText(missing.length > 0 ? missing : ["can_view_catalog"]));
    if (statement.isRefUnclear && missing.length === 0) return say(REFERENCE_UNCLEAR);
    return { kind: "tool", callId: CATALOG_CALL_ID, name: CATALOG_TOOL_NAME, input: catalogSearchInput(statement.tokens) };
  }
  if (missing.length > 0) return say(missingPermissionText(missing));
  if (catalog.status === "refused") return say("The wine list couldn’t be read, so no delivery was prepared.");
  if (catalog.status === "error") return say("The wine list couldn’t be read just now, so no delivery was prepared. Try again in a moment.");

  const { wines, matched } = catalog.output, words = nameWordsIn(statement.tokens).join(" ");
  const settled = settle(wines, optionOf, () => false, asked);
  const isCut = asked.picked === undefined && (catalog.truncated || matched > wines.length);
  switch (settled.kind) {
    case "none": return say(isCut ? `${matched} wines come close to “${words}”, too many to read here. No delivery was prepared. ${AGAIN}`
      : `Nothing on your wine list matches “${words}”, so no delivery was prepared. Check the name or vintage, or add the wine to your list first.`);
    case "gone": return say(`That one is no longer on your wine list as it was shown, so no delivery was prepared. ${AGAIN}`);
    case "unnamed": return say(`No wine was named, so no delivery was prepared. ${AGAIN}`);
    case "left": return say(`${quoted(settled.words)} couldn’t be used, so no delivery was prepared. The closest wine on your list is ${optionOf(settled.row).label}. Every delivery is recorded in Venue stock, at the time you confirm it. ${AGAIN}`);
  }
  const rows = settled.kind === "many" ? settled.rows : [settled.row], labels = [...new Set(rows.map((wine) => optionOf(wine).label))];
  // With part of the list unread, another wine may fit as well.
  if (isCut || labels.length > 1) {
    return say(`${isCut ? `${matched} wines match that.` : `More than one wine matches “${words}”.`} Which one arrived? ${WHICH_HINT}\n${listed(labels)}`);
  }
  if (rows.length > 1) return say(`Your wine list has ${rows.length} wines written as ${labels[0]}, so no delivery was prepared: it couldn’t say which one arrived. Record this one on the Receive page.`);

  const [target] = rows, option = optionOf(target), amount = amountOf(asked), refused = amountRefused(asked, option);
  if (amount?.unit === "case") return say(`${CASES} ${PLURAL_KIND[target.packageKind] ?? "of them"} arrived. The wine is:\n- ${option.label}`);
  if (!amount || refused !== null || amount.value < 1 || amount.value > MAX_PACKAGE_COUNT) {
    const range = amount && amount.value > MAX_PACKAGE_COUNT ? "from 1 to 1,000. A bigger delivery is recorded in parts" : "1 or more";
    return say(`${RECEIVE_AMOUNT}, ${range}. No delivery was prepared.${refused ? ` ${refused}` : ""} The wine is:\n- ${option.label}`);
  }
  return {
    kind: "propose",
    intent: {
      kind: "receive.commit", approvalId: target.approvalId, packageId: target.packageId,
      packageCount: String(amount.value), sourceRef: statement.ref ?? DEFAULT_RECEIVE_SOURCE_REF,
    },
  };
}
