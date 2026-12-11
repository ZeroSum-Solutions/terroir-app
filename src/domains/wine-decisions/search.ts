import { z } from "zod";
import type { TypeSafeJevClient } from "@/adapters/llm/typesafe-jev";
import { evaluateWineDecision, type DecisionOptions, type WineDecisionInput, type WineDecisionResult } from "./decision";

const SearchFiltersSchema = z.object({
  style: z.enum(["red", "white", "rose", "sparkling", "fortified", "dessert"]).optional(),
  region: z.string().trim().min(1).max(100).optional(),
  grape: z.string().trim().min(1).max(100).optional(),
  vintageFrom: z.number().int().min(1800).max(2100).optional(),
  vintageTo: z.number().int().min(1800).max(2100).optional(),
}).strict().refine((filters) => filters.vintageFrom === undefined || filters.vintageTo === undefined || filters.vintageFrom <= filters.vintageTo);
export type WineSearchFilters = z.input<typeof SearchFiltersSchema>;
export type WineSearchInput = Omit<WineDecisionInput, "task" | "candidates"> & { filters?: WineSearchFilters };
export type WineSearchAssessment = { decision: WineDecisionResult; filters?: WineSearchFilters };

/** Explicit filters stay caller-owned: the model selects only a read-only intent, never SQL, scope or filter values. */
export async function evaluateWineSearch(
  client: TypeSafeJevClient,
  input: WineSearchInput,
  options: DecisionOptions = {},
): Promise<WineSearchAssessment> {
  const parsed = SearchFiltersSchema.safeParse(input.filters ?? {});
  if (!parsed.success) return { decision: { status: "unavailable", reason: "invalid_filters" } };
  const { filters: _filters, ...context } = input;
  const decision = await evaluateWineDecision(client, {
    ...context, task: "search_intent",
    candidates: [
      { id: "wine_name", description: "Search an explicitly named wine or cuvee." },
      { id: "producer", description: "Search wines by an explicitly named producer." },
      { id: "region", description: "Search wines by an explicitly named geographic region." },
      { id: "grape", description: "Search wines by an explicitly named grape variety." },
      { id: "style", description: "Search wines by an explicitly described wine style." },
    ],
  }, options);
  return { decision, filters: parsed.data };
}

/** Supported/contradicted/uncertain preserves abstention instead of forcing uncertain evidence into a boolean. */
export async function evaluateWineEvidence(
  client: TypeSafeJevClient,
  input: Omit<WineDecisionInput, "task" | "candidates">,
  options: DecisionOptions = {},
): Promise<WineDecisionResult> {
  return evaluateWineDecision(client, {
    ...input, task: "identity_alignment",
    candidates: [
      { id: "supported", description: "The supplied sourced facts directly support the claim in the query." },
      { id: "contradicted", description: "The supplied sourced facts directly contradict the claim in the query." },
    ],
  }, options);
}
