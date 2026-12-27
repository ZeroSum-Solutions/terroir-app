import type { AgentContext } from "@/domains/agents/context";
import type { VenueNames } from "@/domains/agents/question-gate";
import { scopeOf, TOOL_CAPABILITIES, type ToolPorts } from "@/domains/agents/tools";

/**
 * The wine and place names on this venue's records that this person can see:
 * what is in stock and where, and what is approved. It throws when either can't
 * be read, or when the person may not look wines up, so nobody is asked with
 * half the names. Stock is the read the turn's tools share.
 */
export async function readVenueNames(ports: Pick<ToolPorts, "stock" | "catalog">, context: AgentContext): Promise<VenueNames> {
  if (!context.actor.capabilities.includes(TOOL_CAPABILITIES.viewCatalog)) throw new Error("names_not_readable");
  const scope = scopeOf(context);
  const [stock, approved] = await Promise.all([ports.stock.readStock(scope), ports.catalog.listApproved(scope)]);
  const here = (row: { businessId: string; venueId: string }) => row.businessId === scope.businessId && row.venueId === scope.venueId;
  const held = [...stock.lots, ...stock.bottles].filter(here);
  const wines = new Map([...held.map((row) => row.identity), ...approved.filter(here)]
    .map(({ producerName, wineName }) => [JSON.stringify([producerName, wineName]), { producer: producerName, name: wineName }]));
  return { wines: [...wines.values()], places: [...new Set(held.map((row) => row.locationLabel))] };
}
