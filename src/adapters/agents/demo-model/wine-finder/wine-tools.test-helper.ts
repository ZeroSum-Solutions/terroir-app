import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { createReadToolRegistry } from "@/domains/agents/tools";
import { fakePorts, OBSERVED, type FakeData } from "@/domains/agents/tools/fixtures.test-helper";
import { rankWines } from "@/adapters/agents/tools/wine-knowledge-port";

/** The read tools with this wine stock behind them, ranked by the real ranking. */
export function toolsWith(wines: readonly AdviceCandidate[], data: FakeData = {}) {
  return createReadToolRegistry({ ...fakePorts(data).ports, wineKnowledge: { findWines: async (scope, query) => rankWines(wines, query, scope, OBSERVED) } });
}
