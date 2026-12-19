import { createReadToolRegistry, type ToolPorts, type ToolRegistry } from "@/domains/agents/tools";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createBottleReadPort } from "./bottle-port";
import { createCatalogReadPort, createReceiptCostPort, createReceivingReadPort } from "./receiving-ports";
import { createStockReadPort } from "./stock-ports";

export { BottleReadUnavailable } from "./bottle-port";
export { CatalogReadUnavailable, ReceiptCostUnavailable } from "./receiving-ports";
export { custodyScope, pilotScope, UnseenBottleUnavailable } from "./stock-ports";

/**
 * Ports for the read tools over the caller's OWN authenticated client. Never
 * pass a service-role client: these reads rely on row-level security, and the
 * scope checks in the domain are a second line, not the boundary.
 */
export function createAgentToolPorts(client: ReceivingDb, now: () => Date = () => new Date()): ToolPorts {
  return {
    stock: createStockReadPort(client, now),
    bottles: createBottleReadPort(client, now),
    receiving: createReceivingReadPort(client, now),
    costs: createReceiptCostPort(client),
    catalog: createCatalogReadPort(client),
    now,
  };
}

/** The registry conversation code uses, bound to the caller's client. */
export function createAgentReadToolRegistry(client: ReceivingDb, now: () => Date = () => new Date()): ToolRegistry {
  return createReadToolRegistry(createAgentToolPorts(client, now));
}
