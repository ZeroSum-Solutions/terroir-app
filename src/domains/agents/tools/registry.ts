import { z } from "zod";

import { toolContextSchema, type ToolContext } from "./context";
import {
  evidenceRefSchema,
  readOutcomeSchema,
  TOOL_EVIDENCE_CEILING,
  TOOL_NAME_PATTERN,
  ToolRefusal,
  type AgentTool,
  type ToolListing,
  type ToolRegistry,
  type ToolResult,
} from "./contract";

/** Any tool, whatever its input and output types. */
export type AnyAgentTool = AgentTool<unknown, unknown>;

const envelopeSchema = z.strictObject({
  data: z.unknown(),
  evidence: z.array(evidenceRefSchema).max(TOOL_EVIDENCE_CEILING),
  truncated: z.boolean(),
  read: readOutcomeSchema.optional(),
});

/** Field names that carry money. Without `canSeeCost` none may appear, at any depth. */
const COST_KEY = /cost|price|amount|currency/i;

function findKey(value: unknown, test: (key: string) => boolean): boolean {
  if (Array.isArray(value)) return value.some((item) => findKey(item, test));
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) => test(key) || findKey(child, test));
}

function hasNumber(value: unknown): boolean {
  if (typeof value === "number") return true;
  if (Array.isArray(value)) return value.some(hasNumber);
  if (value === null || typeof value !== "object") return false;
  return Object.values(value).some(hasNumber);
}

function parseContext(value: unknown): ToolContext {
  const parsed = toolContextSchema.safeParse(value);
  if (!parsed.success) throw new ToolRefusal("invalid_context");
  return parsed.data;
}

function permitted(tool: AnyAgentTool, context: ToolContext): boolean {
  const held = new Set(context.actor.capabilities);
  return tool.requires.every((capability) => held.has(capability));
}

function jsonSchema(tool: AnyAgentTool): unknown {
  return z.toJSONSchema(tool.inputSchema, { io: "input", unrepresentable: "any" });
}

/**
 * Builds the registry conversation code calls. It is the enforcement point:
 * it re-checks capabilities on every run (it never trusts `list`), validates
 * input and output against the tool's own schemas, refuses money fields the
 * actor may not see, refuses numbers that arrive without evidence, and refuses
 * a result with more evidence than `TOOL_EVIDENCE_CEILING` (each tool fits its
 * answer inside it and marks the cut with `truncated`).
 */
export function createToolRegistry(tools: readonly AnyAgentTool[]): ToolRegistry {
  const byName = new Map<string, AnyAgentTool>();
  for (const tool of tools) {
    if (!TOOL_NAME_PATTERN.test(tool.name)) throw new Error(`tool_name_invalid:${tool.name}`);
    if (byName.has(tool.name)) throw new Error(`tool_name_duplicate:${tool.name}`);
    if (tool.effect !== "read") throw new Error(`tool_effect_unsupported:${tool.name}`);
    byName.set(tool.name, tool);
  }
  const schemas = new Map([...byName.values()].map((tool) => [tool.name, jsonSchema(tool)]));

  return {
    list(context: ToolContext): ToolListing[] {
      const parsed = toolContextSchema.safeParse(context);
      if (!parsed.success) return [];
      return [...byName.values()]
        .filter((tool) => permitted(tool, parsed.data))
        .map((tool) => ({ name: tool.name, description: tool.description, inputJsonSchema: schemas.get(tool.name) }));
    },

    async run(context: ToolContext, name: string, input: unknown): Promise<ToolResult<unknown>> {
      const tool = byName.get(name);
      if (!tool) throw new ToolRefusal("unknown_tool");
      const checked = parseContext(context);
      if (!permitted(tool, checked)) throw new ToolRefusal("forbidden");
      const parsedInput = tool.inputSchema.safeParse(input);
      if (!parsedInput.success) throw new ToolRefusal("invalid_input", "The tool input does not match its schema.");

      let result: unknown;
      try {
        result = await tool.run(checked, parsedInput.data);
      } catch (error) {
        if (error instanceof ToolRefusal) throw error;
        throw new ToolRefusal("unavailable", "The records could not be read.", { cause: error });
      }

      const envelope = envelopeSchema.safeParse(result);
      if (!envelope.success) throw new ToolRefusal("invalid_output");
      const data = tool.outputSchema.safeParse(envelope.data.data);
      if (!data.success) throw new ToolRefusal("invalid_output");
      if (!checked.limits.canSeeCost && findKey(data.data, (key) => COST_KEY.test(key))) {
        throw new ToolRefusal("cost_hidden");
      }
      if (hasNumber(data.data) && envelope.data.evidence.length === 0) throw new ToolRefusal("missing_evidence");
      const { evidence, truncated, read } = envelope.data;
      return { data: data.data, evidence, truncated, ...(read === undefined ? {} : { read }) };
    },
  };
}
