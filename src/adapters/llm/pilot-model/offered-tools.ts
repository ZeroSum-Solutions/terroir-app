import { z } from "zod";

import { countIntentSchema } from "@/domains/agents";
import type { AgentContext } from "@/domains/agents/context";
import { RECEIVE_CAPABILITIES } from "@/domains/agents/conversation";
import { COUNT_CAPABILITIES } from "@/domains/agents/conversation/propose-count-step";
import type { ModelToolSpec } from "@/domains/agents/model";
import { receivingIntentSchema } from "@/domains/agents/receiving-role";
import type { AllowedDataClass } from "./policy";
import { isRecord, isToolPermitted, type Obj } from "./title-sanitize";

/**
 * What a live model is offered in one step: the read tools this venue's data
 * consent covers, and the propose tool with a schema for each kind this person
 * may prepare. Every record id in these schemas is a turn-local `ref_N` token,
 * because that is the only form of an id the model is ever shown.
 */

export type RedactedToolOffer = Readonly<{ name: string; description: string; inputJsonSchema: Record<string, unknown> }>;

export const PROPOSE_TOOL_NAME = "terroir_propose" as const;

/** The longest tool description sent. Descriptions are fixed text of ours; a cut one loses the rule it ends with. */
const MAX_DESCRIPTION = 2_600;
const MAX_TOOLS = 24;
export const REF_PATTERN = "^ref_[1-9][0-9]*$";
const SAMPLE_ID = "0b9c8a7e-6d5f-4c3b-8a19-0f1e2d3c4b5a";

/** True for a string schema that takes a raw record id and would refuse the token the model has instead. */
function wantsRawId(node: Obj): boolean {
  if (node.type !== "string") return false;
  if (node.format === "uuid") return true;
  if (typeof node.pattern !== "string") return false;
  try {
    const pattern = new RegExp(node.pattern);
    return pattern.test(SAMPLE_ID) && !pattern.test("ref_1");
  } catch {
    return false;
  }
}

/** A copy of a JSON schema whose record ids are `ref_N` tokens. Everything else is kept, except the dialect line. */
function withRefIds(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withRefIds);
  if (!isRecord(node)) return node;
  const out: Obj = {};
  for (const [key, value] of Object.entries(node)) if (key !== "$schema") out[key] = withRefIds(value);
  if (!wantsRawId(node)) return out;
  delete out.format;
  return { ...out, pattern: REF_PATTERN };
}

/** Read tools whose data class this venue agreed to send. Another tool's answer would be withheld, so it isn't offered. */
export function offeredReadTools(tools: readonly ModelToolSpec[], allowed: ReadonlySet<AllowedDataClass>): RedactedToolOffer[] {
  return tools.filter((tool) => isToolPermitted(tool.name, allowed)).slice(0, MAX_TOOLS).map((tool) => ({
    name: tool.name.slice(0, 128),
    description: tool.description.slice(0, MAX_DESCRIPTION),
    inputJsonSchema: isRecord(tool.inputJsonSchema) ? withRefIds(tool.inputJsonSchema) as Obj : { type: "object", properties: {} },
  }));
}

const [receiveIntent] = receivingIntentSchema.options;

/**
 * One kind a model may propose, taken from the domain's own intent schema
 * without the fields the turn supplies: `proposalId` and `operationKey` are
 * derived, and scope comes from the context. `reads` is the data class its ids
 * are read from; without that consent there is nothing it could name. The
 * same goes for a person who may receive but not look up wines.
 */
const PROPOSABLE = [
  {
    kind: "count", capabilities: COUNT_CAPABILITIES, reads: "stock_summary",
    schema: countIntentSchema.omit({ proposalId: true, operationKey: true }),
    note: "count.commit records how much is really there. Every item must come from stock_on_hand evidence in this turn, each one once: "
      + "an open bottle by bottleId with countedRemainingMl, or sealed packages by lotId and custodyLocationId with countedPackages.",
  },
  {
    kind: "delivery", capabilities: [...RECEIVE_CAPABILITIES["receive.commit"], "can_view_catalog"], reads: "catalog_summary",
    schema: receiveIntent.omit({ proposalId: true, operationKey: true }),
    note: "receive.commit records a delivery of one approved wine. approvalId and packageId must come from the same catalog result in this turn. "
      + "packageCount is a whole number written as text, such as \"6\". sourceRef is the delivery reference the person gave, or \"Ask Terroir\" if they gave none, on one line with no spaces around it.",
  },
] as const satisfies readonly { kind: string; capabilities: readonly string[]; reads: AllowedDataClass; schema: z.ZodType; note: string }[];

function proposable(context: AgentContext, allowed: ReadonlySet<AllowedDataClass>) {
  const held = new Set(context.actor?.capabilities ?? []);
  return PROPOSABLE.filter((entry) => allowed.has(entry.reads) && entry.capabilities.every((capability) => held.has(capability)));
}

/** The kinds of draft this person can't have prepared here, in plain words, so the model can say so. */
export function withheldKinds(context: AgentContext, allowed: ReadonlySet<AllowedDataClass>): string[] {
  const offered = proposable(context, allowed);
  return PROPOSABLE.filter((entry) => !offered.includes(entry)).map((entry) => entry.kind);
}

/** The propose tool with only the kinds this person may prepare, or null when there are none. */
export function offeredProposeTool(context: AgentContext, allowed: ReadonlySet<AllowedDataClass>): RedactedToolOffer | null {
  const kinds = proposable(context, allowed);
  if (kinds.length === 0) return null;
  const schemas = kinds.map(({ schema }) => withRefIds(z.toJSONSchema(schema, { io: "input" })) as Obj);
  return {
    name: PROPOSE_TOOL_NAME,
    description: ["Prepare one draft for a person to check. It changes nothing: a person confirms or rejects it. Call it only when the person asked for it, "
      + "and only with ref_N tokens shown in this turn.", ...kinds.map(({ note }) => note)].join(" "),
    inputJsonSchema: {
      type: "object", properties: { intent: schemas.length === 1 ? schemas[0] : { anyOf: schemas } }, required: ["intent"], additionalProperties: false,
    },
  };
}

/** True when an intent, its tokens already turned back into ids, is one of the kinds this person was offered. */
export function isOfferedIntent(intent: unknown, context: AgentContext, allowed: ReadonlySet<AllowedDataClass>): boolean {
  return proposable(context, allowed).some(({ schema }) => schema.safeParse(intent).success);
}
