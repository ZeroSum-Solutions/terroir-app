import type { AgentContext } from "@/domains/agents/context";
import type { VenueNames } from "@/domains/agents/question-gate";
import { scopeOf, TOOL_CAPABILITIES, type ToolPorts, type ToolScope } from "@/domains/agents/tools";
import { CANDIDATE_LIMIT, searchable, searchWords, SEARCH_WORDS_MAX } from "@/domains/agents/tools/catalog-search";

type Ports = Pick<ToolPorts, "stock" | "catalog">;

/** Every approved wine that shares a word with what was said. The whole list is read only when the search can't do it. */
async function approvedLike({ catalog }: Ports, scope: ToolScope, said: string) {
  const words = searchWords(said), groups = Array.from({ length: Math.ceil(words.length / SEARCH_WORDS_MAX) }, (_, n) => words.slice(n * SEARCH_WORDS_MAX, (n + 1) * SEARCH_WORDS_MAX));
  if (catalog.searchCandidates && groups.every(searchable)) {
    const found = await Promise.all(groups.map((group) => catalog.searchCandidates!(scope, group, CANDIDATE_LIMIT)));
    if (found.every((part) => part !== null)) return found.flatMap((part) => part.rows);
  }
  return catalog.listApproved(scope);
}

/**
 * The wine and place names this person can already see here: wines in stock or
 * approved, and every place, with or without stock. Null for a person who may
 * not look wines up. Stock is the read the tools share, so it costs a turn no
 * second one. A read that fails is thrown, so the turn ends before any
 * provider is asked.
 */
export async function readVenueNames(ports: Ports, context: AgentContext, said: string, readPlaces: (scope: ToolScope) => Promise<readonly string[]>): Promise<VenueNames | null> {
  if (!context.actor.capabilities.includes(TOOL_CAPABILITIES.viewCatalog)) return null;
  const scope = scopeOf(context);
  const [stock, approved, places] = await Promise.all([ports.stock.readStock(scope), approvedLike(ports, scope, said), readPlaces(scope)]);
  const isHere = (row: { businessId: string; venueId: string }) => row.businessId === scope.businessId && row.venueId === scope.venueId;
  const wines = new Map([...[...stock.lots, ...stock.bottles].filter(isHere).map((row) => row.identity), ...approved.filter(isHere)]
    .map(({ producerName, wineName }) => [JSON.stringify([producerName, wineName]), { producer: producerName, name: wineName }]));
  return { wines: [...wines.values()], places };
}
