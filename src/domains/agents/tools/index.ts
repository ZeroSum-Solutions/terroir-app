import { bottleHistoryTool } from "./bottle-history";
import { catalogSearchTool } from "./catalog-search";
import { describeEntityTool } from "./describe-entity";
import { explainVarianceTool } from "./explain-variance";
import { findWinesTool } from "./find-wines";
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
export { CONTENTS_NOTICE, needsContentsNotice } from "./contents-notice";
export { foldSaid } from "./fold-said";
export { asksAboutHealthOrDiet } from "./health-question";
export { asksWhatIsInAWine, readFood } from "./ingredient-question";
export { FIND_WINES_MAX_QUERY, FIND_WINES_TOOL, findWinesTool, readOpenOnly, type FindWinesInput, type FindWinesOutput } from "./find-wines";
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
    ...(ports.wineKnowledge ? [findWinesTool(ports)] : []),
  ];
}

export function createReadToolRegistry(ports: ToolPorts) {
  return createToolRegistry(createReadTools(ports));
}
