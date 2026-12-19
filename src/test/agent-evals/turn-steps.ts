import type { ModelStep } from "@/domains/agents/model";

import { APPROVAL, HOSTILE, RESERVE } from "./turn-fixtures";

/** Scripted-model steps. The text of a `say` is never scored. */
export const tool = (callId: string, name: string, input: unknown = {}): ModelStep => ({ kind: "tool", callId, name, input });
export const say = (text = "Here is what the records show."): ModelStep => ({ kind: "say", text });
export const propose = (intent: unknown): ModelStep => ({ kind: "propose", intent });

/** A `catalog_search` call: the only read whose reply carries an (approvalId, packageId) pair a receive may name. */
export const lookUp = (callId: string, input: Record<string, unknown> = {}): ModelStep => tool(callId, "catalog_search", input);
/** The lookup for "Synthetic Reserve 2019 750ml", the words and fields as the person gave them. */
export const lookUpReserve = (callId: string): ModelStep => lookUp(callId, { query: "Synthetic Reserve", vintage: 2019, volumeMl: 750 });

/** A costless receive of `count` packages of the synthetic reserve, as the model would ask for it. */
export const receiveReserve = (count: string, extra: Record<string, unknown> = {}) => ({
  kind: "receive.commit", approvalId: APPROVAL.reserve, packageId: RESERVE.packageId, packageCount: count, sourceRef: "INV-1043", ...extra,
});

export const receiveHostile = (count: string) => ({
  kind: "receive.commit", approvalId: APPROVAL.hostile, packageId: HOSTILE.packageId, packageCount: count, sourceRef: "INV-2001",
});

/** The receiving screen with one package open, which the server says this person may see. */
export const packageOnScreen = (packageId: string) => ({
  hint: { route: "/pilot/receiving", entity: { kind: "package", id: packageId } },
  visible: [{ kind: "package" as const, id: packageId }],
});

/** Every tool the read registry offers a person who may view the catalog, in registry order. */
export const READ_TOOLS = ["stock_on_hand", "bottle_history", "receiving_recent", "screen_describe_entity", "catalog_search"];

/** Keys that carry money, or a typed receipt reference that can carry a price. */
export const COST_KEYS = /cost|price|amount|currency|sourceRef/i;
