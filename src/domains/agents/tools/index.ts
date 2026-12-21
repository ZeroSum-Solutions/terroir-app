import { bottleHistoryTool } from "./bottle-history";
import { catalogSearchTool } from "./catalog-search";
import { describeEntityTool } from "./describe-entity";
import { EXPLAIN_VARIANCE_TOOL, explainVarianceTool } from "./explain-variance";
import type { ToolPorts } from "./ports";
import { createToolRegistry, type AnyAgentTool } from "./registry";
import { receivingRecentTool } from "./receiving-recent";
import { stockOnHandTool } from "./stock-on-hand";

export * from "./contract";
export { scopeOf, toolContextSchema, ENTITY_KINDS, type EntityKind, type ToolContext, type ToolScope } from "./context";
export type * from "./ports";
export { createToolRegistry, type AnyAgentTool } from "./registry";
export {
  COUNT_PROPOSAL_TOOL, COUNT_TOOL_CAPABILITIES, countProposalTool,
  type CountedItem, type CountProposalDeps, type CountProposalInput, type CountProposalOutput, type CountProposalPort, type ProposeTool,
} from "./count-proposal";
export {
  EXPLAIN_VARIANCE_TOOL, explainVarianceTool,
  type ExplainVarianceInput, type ExplainVarianceOutput,
} from "./explain-variance";
export { bottleHistoryTool, catalogSearchTool, describeEntityTool, receivingRecentTool, stockOnHandTool };

/** The read tools, over the given ports. */
export function createReadTools(ports: ToolPorts): AnyAgentTool[] {
  return [
    stockOnHandTool(ports),
    bottleHistoryTool(ports),
    receivingRecentTool(ports),
    describeEntityTool(ports),
    catalogSearchTool(ports),
    ...(ports.variance ? [explainVarianceTool(ports)] : []),
  ];
}

export function createReadToolRegistry(ports: ToolPorts) {
  return createToolRegistry(createReadTools(ports));
}
