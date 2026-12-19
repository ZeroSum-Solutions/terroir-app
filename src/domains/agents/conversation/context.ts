import { agentContextSchema } from "../context/contract";
import { agentId } from "../proposal";
import type { TurnContext } from "./ports";

/**
 * The canonical context schema (slice 1) plus what a turn needs on top of it:
 * the ids a proposal identity is derived from must be UUIDs, and a turn is
 * numbered from 1 (the canonical contract allows 0). Parsing builds a new
 * object (strict, lowercased UUIDs), so nothing the caller still holds a
 * reference to can reach the snapshot.
 */
const turnContextSchema = agentContextSchema.superRefine((context, issues) => {
  const ids = [context.actor.userId, context.actor.memberId, context.place.businessId, context.place.venueId, context.conversation.id];
  if (!ids.every((value) => agentId.safeParse(value).success)) issues.addIssue({ code: "custom", message: "turn ids must be UUIDs" });
  if (context.conversation.turn < 1) issues.addIssue({ code: "custom", message: "turns start at 1" });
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
