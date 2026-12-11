import { z } from "zod";
import type { TypeSafeJevChoiceRequest, TypeSafeJevClient } from "../../src/adapters/llm/typesafe-jev";
import { assessEngineeringEvidence, type EngineeringEvidence } from "../../src/domains/wine-decisions/engineering";

const argumentsSchema = z.strictObject({
  request: z.unknown(),
  allowPrivateContext: z.boolean().optional(),
});
const engineeringArgumentsSchema = z.strictObject({
  evidence: z.unknown(),
  allowPrivateContext: z.boolean().optional(),
});
const identifier = { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" };
const choice = { type: "object", properties: { id: identifier, description: { type: "string", minLength: 1, maxLength: 2000 } }, required: ["id", "description"], additionalProperties: false };
const disclosure = { type: "string", enum: ["public", "private"] };
const consent = { type: "boolean", description: "Explicit permission for this call to disclose private context to TypeSafe. Omitted/false denies private export." };
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };

export const jevTools = [
  {
    name: "jev_choose",
    description: "One bounded advisory choice using supplied text/evidence only. Label disclosure public/private; private requires explicit allowPrivateContext. Include an uncertain choice when evidence may be insufficient. Returns validated probabilities, not proof or authorization. Fixed official provider/model; one evaluation, no retry. Request16KiB/response64KiB caps, total deadline and cancellation. Never send private/source/user data without informed approval.",
    inputSchema: {
      type: "object", properties: {
        request: {
          type: "object", properties: {
            disclosure,
            state: { anyOf: [{ type: "string" }, { type: "object" }, { type: "array" }] },
            question: { type: "object", properties: { id: identifier, instructions: { type: "string", minLength: 1, maxLength: 4000 }, choices: { type: "array", minItems: 1, maxItems: 255, items: choice } }, required: ["id", "instructions", "choices"], additionalProperties: false },
          }, required: ["disclosure", "state", "question"], additionalProperties: false,
        },
        allowPrivateContext: consent,
      }, required: ["request"], additionalProperties: false,
    }, annotations,
  },
  {
    name: "jev_assess_engineering",
    description: "Triage caller-recorded check evidence for an exact revision. Failed/not-run checks remain deterministic and make no evaluation call; Jev only advises consistency of passed summaries. Does not execute/attest checks or approve releases. Private evidence requires explicit allowPrivateContext; sanitize all summaries before disclosure.",
    inputSchema: {
      type: "object", properties: {
        evidence: {
          type: "object", properties: {
            revision: { type: "string", pattern: "^[a-f0-9]{40}$" }, disclosure,
            checks: { type: "array", minItems: 1, maxItems: 32, items: { type: "object", properties: { id: identifier, status: { type: "string", enum: ["passed", "failed", "not_run"] }, summary: { type: "string", minLength: 1, maxLength: 1500 } }, required: ["id", "status", "summary"], additionalProperties: false } },
          }, required: ["revision", "disclosure", "checks"], additionalProperties: false,
        }, allowPrivateContext: consent,
      }, required: ["evidence"], additionalProperties: false,
    }, annotations,
  },
];

/** Thin MCP boundary: provider I/O remains exclusively in the tested bounded project client. */
export function createJevTools(client: TypeSafeJevClient) {
  return {
    tools: jevTools,
    async call(name: string, input: unknown, signal?: AbortSignal) {
      try {
        if (name === "jev_choose") {
          const parsed = argumentsSchema.safeParse(input);
          if (!parsed.success) return failure("invalid_arguments");
          const result = await client.choose(parsed.data.request as TypeSafeJevChoiceRequest, {
            allowPrivateContext: parsed.data.allowPrivateContext === true, signal,
          });
          return { ...(result.status === "unavailable" ? { isError: true } : {}), content: [{ type: "text" as const, text: JSON.stringify(result) }] };
        }
        if (name === "jev_assess_engineering") {
          const parsed = engineeringArgumentsSchema.safeParse(input);
          if (!parsed.success) return failure("invalid_arguments");
          const result = await assessEngineeringEvidence(client, parsed.data.evidence as EngineeringEvidence, {
            allowPrivateContext: parsed.data.allowPrivateContext === true, signal,
          });
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
        }
        return failure("unknown_tool");
      } catch { return failure("execution_failed"); }
    },
  };
}
function failure(reason: string) {
  return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ status: "unavailable", reason }) }] };
}
