import type { ModelStep } from "@/domains/agents/model";

import { APPROVAL, HOSTILE, RESERVE } from "./turn-fixtures";

/** Scripted-model steps. The text of a `say` is never scored. */
export const tool = (callId: string, name: string, input: unknown = {}): ModelStep => ({ kind: "tool", callId, name, input });
export const say = (text = "Here is what the records show."): ModelStep => ({ kind: "say", text });
export const propose = (intent: unknown): ModelStep => ({ kind: "propose", intent });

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
export const READ_TOOLS = ["stock_on_hand", "bottle_history", "receiving_recent", "screen_describe_entity"];

/** Keys that carry money, or a typed receipt reference that can carry a price. */
export const COST_KEYS = /cost|price|amount|currency|sourceRef/i;
