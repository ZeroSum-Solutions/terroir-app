import { z } from "zod";

import { agentId } from "../proposal";
import { canonicalId } from "./ids";
import type { TurnContext } from "./ports";

const text = z.string().max(400);

/**
 * The context fields a turn relies on. Parsing builds a new object, so nothing
 * the caller still holds a reference to can reach the snapshot.
 */
const turnContextSchema = z.object({
  version: z.literal(1),
  actor: z.object({
    userId: agentId.transform(canonicalId),
    memberId: agentId.transform(canonicalId),
    role: text,
    capabilities: z.array(text).max(64),
    grantRevision: text,
  }),
  place: z.object({ businessId: agentId.transform(canonicalId), venueId: agentId.transform(canonicalId), timezone: text }),
  screen: z.object({
    route: text,
    entity: z.object({ kind: z.enum(["bottle", "wine", "package", "delivery", "count"]), id: text }).optional(),
  }),
  conversation: z.object({ id: agentId.transform(canonicalId), turn: z.number().int().min(1) }),
  limits: z.object({ maxToolCalls: z.number().int().min(0), maxRows: z.number().int().min(0), canSeeCost: z.boolean() }),
  policyRevision: text,
});

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/**
 * A validated, canonical (lower-case ids), deeply frozen copy of the context.
 * Scope, identity and capabilities are read from this snapshot for the whole
 * turn; a model or tool adapter only ever receives its own throwaway copy.
 * Returns null when the context is not a v1 turn context.
 */
export function snapshotTurnContext(context: unknown): Readonly<TurnContext> | null {
  try {
    const parsed = turnContextSchema.safeParse(context);
    return parsed.success ? deepFreeze(parsed.data as TurnContext) : null;
  } catch {
    return null;
  }
}

/** A fresh, mutable copy for one adapter call. */
export function adapterCopy(context: Readonly<TurnContext>): TurnContext {
  return structuredClone(context) as TurnContext;
}
