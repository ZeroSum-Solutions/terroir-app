import { z, type ZodType } from "zod";

import type { ToolContext } from "./context";

/**
 * The canonical tool contract (v1). Conversation code calls tools only through
 * a `ToolRegistry`; it never imports a tool's port or adapter.
 */

/** Which record a number came from, and when that record was true. */
export type EvidenceRef = { kind: string; id: string; label: string; asOf: string };

export const evidenceRefSchema = z.strictObject({
  kind: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  id: z.string().min(1).max(200),
  label: z.string().max(500),
  /** Any valid ISO datetime, at most 64 characters: fractional seconds have no other limit. */
  asOf: z.string().max(64).datetime({ offset: true }),
});

/**
 * What a read that ran found: `rows`, or `empty` when it matched no record.
 * Every read tool states it on every path; the turn never infers it from data,
 * and a result that leaves it out is never taken as empty.
 */
export type ReadOutcome = "rows" | "empty";
export const readOutcomeSchema = z.enum(["rows", "empty"]);

export type ToolResult<O> = { data: O; evidence: EvidenceRef[]; truncated: boolean; read?: ReadOutcome };

export type AgentTool<I, O> = {
  name: string;
  description: string;
  inputSchema: ZodType<I>;
  outputSchema: ZodType<O>;
  /** Capabilities the actor must hold, all of them. */
  requires: string[];
  /** Slice 2 ships read tools only. */
  effect: "read";
  run(context: ToolContext, input: I): Promise<ToolResult<O>>;
};

export type ToolListing = { name: string; description: string; inputJsonSchema: unknown };

export interface ToolRegistry {
  /** Only the tools the actor may use. */
  list(context: ToolContext): ToolListing[];
  /** Validates input and output; refuses unknown or unpermitted tools with a `ToolRefusal`. */
  run(context: ToolContext, name: string, input: unknown): Promise<ToolResult<unknown>>;
}

export type ToolRefusalCode =
  | "unknown_tool"
  | "invalid_context"
  | "forbidden"
  | "invalid_input"
  | "invalid_output"
  | "cost_hidden"
  | "missing_evidence"
  | "scope_mismatch"
  | "stock_changed"
  | "unavailable";

/**
 * Every refusal a registry or tool raises. `code` is stable and safe to show a
 * model; `message` never carries row data, ids from another scope or a cause.
 */
export class ToolRefusal extends Error {
  readonly code: ToolRefusalCode;
  constructor(code: ToolRefusalCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? code);
    this.name = "ToolRefusal";
    this.code = code;
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

/**
 * Capability names a tool may require: the boolean column names of
 * `public.scope_grants`, verbatim, the same words the server's context lists in
 * `actor.capabilities`. Every read here needs `can_view_catalog`, the grant the
 * stock and receiving reads already need. Cost is not a capability here; it is
 * `limits.canSeeCost`, which the server derives from `view_cost`.
 */
export const TOOL_CAPABILITIES = { viewCatalog: "can_view_catalog" } as const;

/** No tool returns more rows than this, whatever `limits.maxRows` says. */
export const TOOL_ROW_CEILING = 200;

/**
 * No tool result carries more evidence refs than this. The conversation turn
 * accepts no more per result, so each tool fits its answer inside it and says
 * `truncated: true` when something was left out; the registry refuses a result
 * that does not fit.
 */
export const TOOL_EVIDENCE_CEILING = 200;

/**
 * The most seen places the unseen-bottle count sends as an exclusion list. Each
 * uuid is 37 characters, so 50 keep the request near 2 KB. Above it the count
 * is not sent and the answer says the tracked bottles could not be counted.
 */
export const UNSEEN_CHECK_MAX_PLACES = 50;

/**
 * Every tool description ends with this, so the model reads what `truncated`
 * and a partial figure mean before it answers. Descriptions are fixed text: no
 * record value (a producer, wine or place name) is ever written into one.
 */
export const TRUNCATED_NOTE = "When a result says truncated, records may have been left out: never present its counts, "
  + "lists or totals as complete. A partial figure (one marked partial or AtLeast) is a lower bound over the "
  + "records read: never state it as the amount on hand.";

/**
 * Stock observations are advisory. A stock read is a snapshot taken once per
 * turn; nothing downstream rechecks it. Confirming a receiving proposal
 * rechecks the catalog approval and the proposal's own basis (0170), never a
 * stock balance. So no stock figure may be presented as a precondition for a
 * quantity. FOLLOW-UP: a fresh balance check at confirmation before any
 * stock-dependent quantity recommendation is enabled.
 */
export const STOCK_ADVISORY_NOTE = "Stock figures are advisory: an observation as of each record's asOf, read once per "
  + "turn. Confirming a proposal rechecks the catalog, never these balances, so never present a stock figure as a "
  + "precondition for a quantity or as checked at confirmation.";

export function rowCap(context: ToolContext): number {
  return Math.max(1, Math.min(context.limits.maxRows, TOOL_ROW_CEILING));
}

/** Tool names follow the strictest provider rule (no dots), so they pass through unchanged. */
export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

export const toolUuid = z.string().regex(
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
);
export const isoTime = z.string().datetime({ offset: true });

export type SafeToolOutcome = { ok: true; result: ToolResult<unknown> } | { ok: false; code: ToolRefusalCode };

/**
 * Runs a tool and returns a stable refusal code instead of throwing, so callers
 * can tell refusals apart without parsing errors. Neither the message nor the
 * cause of an error is returned: nothing from a failed read can reach model text.
 */
export async function runSafely(registry: ToolRegistry, context: ToolContext, name: string, input: unknown): Promise<SafeToolOutcome> {
  try {
    return { ok: true, result: await registry.run(context, name, input) };
  } catch (error) {
    return { ok: false, code: error instanceof ToolRefusal ? error.code : "unavailable" };
  }
}
