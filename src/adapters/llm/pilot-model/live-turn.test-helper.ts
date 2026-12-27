import { z } from "zod";

import { MODEL_FAULT_CODES } from "@/domains/agents/conversation/ports";
import { ProposalError, countProposalViewSchema, type CountProposalWriter, type ProposalWriter } from "@/domains/agents";
import { countProposalView, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { jsonResponse } from "./pilot-model.test-helper";

type Json = Record<string, unknown>;
type Block = { type: string; name?: string; content?: string; input?: unknown };
export type WireBody = {
  system: string; tools?: { name: string; description: string; input_schema: Json }[]; tool_choice?: unknown;
  messages: { role: string; content: string | Block[] }[];
};

/** What the person wants, in the words a model would take from the question. It holds no id. */
export type Goal = { read: string; say?: Json; kind: string; items?: string[]; amount: number };

/** Every token the last tool result showed, by the field it goes in, read the way the system prompt explains. */
function shownRefs(body: WireBody): Record<string, string> {
  const results = body.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((block) => block.type === "tool_result");
  const text = String(results.at(-1)?.content);
  const refs: Record<string, string> = {};
  const lot = /stock_lot:(ref_\d+)@(ref_\d+)/.exec(text);
  if (lot) Object.assign(refs, { lotId: lot[1], custodyLocationId: lot[2] });
  const bottle = /bottle:(ref_\d+)/.exec(text);
  if (bottle) refs.bottleId = bottle[1];
  for (const [, key, token] of text.matchAll(/"(\w+)":"(ref_\d+)"/g)) refs[key] ??= token;
  return refs;
}

/** Fills a JSON schema from the goal and the shown tokens. It knows nothing the request didn't say. */
function fill(schema: Json, key: string, goal: Goal, refs: Record<string, string>): unknown {
  const options = (schema.anyOf ?? schema.oneOf) as Json[] | undefined;
  if (options) {
    const wanted = [goal.kind, ...(goal.items ?? [])];
    const option = options.find((entry) => wanted.includes(String(((entry.properties as Record<string, Json>).kind).const)));
    if (!option) throw new Error(`The offered schema has no ${wanted.join(" or ")}.`);
    return fill(option, key, goal, refs);
  }
  if ("const" in schema) return schema.const;
  if (schema.type === "object") {
    return Object.fromEntries((schema.required as string[]).map((name) => [name, fill((schema.properties as Record<string, Json>)[name], name, goal, refs)]));
  }
  if (schema.type === "array") return (goal.items ?? []).map((item) => fill(schema.items as Json, key, { ...goal, items: [item] }, refs));
  if (schema.type === "integer") return goal.amount;
  if (typeof schema.pattern === "string" && new RegExp(schema.pattern).test("ref_1")) return refs[key];
  return typeof schema.pattern === "string" && new RegExp(schema.pattern).test(String(goal.amount)) ? String(goal.amount) : "Ask Terroir";
}

/**
 * A provider that follows only the request: it makes the goal's read, then
 * fills the offered propose schema with tokens it was shown. Every input it
 * sends is first checked against the schema it was offered.
 */
export function schemaFollower(goal: Goal) {
  const bodies: WireBody[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as WireBody;
    bodies.push(body);
    const name = bodies.length === 1 ? goal.read : "terroir_propose";
    const tool = body.tools?.find((entry) => entry.name === name);
    if (!tool) throw new Error(`${name} was not offered.`);
    const input = bodies.length === 1 ? goal.say ?? {} : fill(tool.input_schema, "", goal, shownRefs(body));
    z.fromJSONSchema(tool.input_schema as never).parse(input);
    return jsonResponse({ content: [{ type: "tool_use", id: `toolu_${bodies.length}`, name, input }], stop_reason: "tool_use" });
  };
  return { bodies, fetchImpl };
}

/** The made-up wines these turns name, as the question gate reads them. */
export const readTestNames = async () => ({ wines: [{ producer: "Synthetic Estate", name: "Synthetic Reserve" }, { producer: "Synthetic Estate", name: "Merlot" }], places: [] });

/** Plays provider replies in order and keeps every request. */
export function scriptedProvider(replies: readonly unknown[]) {
  const bodies: WireBody[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)) as WireBody);
    return jsonResponse(replies[Math.min(bodies.length, replies.length) - 1]);
  };
  return { bodies, fetchImpl };
}

export const callOf = (name: string, input: unknown, id = "toolu_a") => ({ content: [{ type: "tool_use", id, name, input }] });
export const sayOf = (text: string) => ({ content: [{ type: "text", text }] });

/** One reply of each kind the turn can't use. */
export const BAD_REPLIES: Readonly<Record<(typeof MODEL_FAULT_CODES)[number], unknown>> = {
  malformed_step: { content: [] },
  multiple_tools: { content: [...callOf("stock_on_hand", {}, "a").content, ...callOf("stock_on_hand", {}, "b").content] },
  unoffered_tool: callOf("delete_everything", {}),
  unknown_ref: callOf("stock_on_hand", { packageId: "ref_99" }),
};

/** A writer that stores what it is given, so a turn can end in a real proposal view. */
export function recordingWriter() {
  const receives: unknown[] = [];
  const counts: unknown[] = [];
  const writer: ProposalWriter & CountProposalWriter = {
    async propose(scope, draft) {
      if (draft.kind !== "receive.commit") throw new ProposalError("STOCK_COMMAND_INVALID");
      receives.push(draft.payload);
      return proposalView({ id: draft.id, businessId: scope.businessId, venueId: scope.venueId, operationKey: draft.payload.operationKey,
        summary: { ...proposalView().summary, packageCount: draft.payload.packageCount } });
    },
    async proposeCount(scope, intent) {
      counts.push(intent.items);
      const basis = { wineName: "Synthetic Reserve", locationLabel: "Rack 1" };
      const items = intent.items.map((item) => (item.kind === "bottle"
        ? { ...item, ...basis, lotId: item.bottleId, capturedCapacityMl: 750, expectedRemainingMl: 450, stateVersion: 1 }
        : { ...item, ...basis, expectedPackages: 4, postingVersion: 1 }));
      const bottles = items.filter((item) => item.kind === "bottle").length;
      return countProposalViewSchema.parse(countProposalView({ id: intent.proposalId, operationKey: intent.operationKey,
        businessId: scope.businessId, venueId: scope.venueId, items,
        summary: { itemCount: items.length, bottleCount: bottles, sealedCount: items.length - bottles, venueName: "Synthetic Venue", undoRestoresWithNewBottles: false } }));
    },
  };
  return { writer, receives, counts };
}
