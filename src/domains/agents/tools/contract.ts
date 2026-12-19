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
  asOf: z.string().datetime({ offset: true }),
});

export type ToolResult<O> = { data: O; evidence: EvidenceRef[]; truncated: boolean };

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
 * Capability names a tool may require. They match the database's own words:
 * `catalog` is `scope_grants.can_view_catalog`, the grant every stock and
 * receiving read already needs. Cost is not a capability here; it is
 * `limits.canSeeCost`, which the server derives from `view_cost`.
 */
export const TOOL_CAPABILITIES = { catalog: "catalog" } as const;

/** No tool returns more rows than this, whatever `limits.maxRows` says. */
export const TOOL_ROW_CEILING = 200;

export function rowCap(context: ToolContext): number {
  return Math.max(1, Math.min(context.limits.maxRows, TOOL_ROW_CEILING));
}

/** Tool names follow the strictest provider rule (no dots), so they pass through unchanged. */
export const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

export const toolUuid = z.string().regex(
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
);
export const isoTime = z.string().datetime({ offset: true });
