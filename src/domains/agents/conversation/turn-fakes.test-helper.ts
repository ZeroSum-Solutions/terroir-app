import { APPROVAL, PACKAGE, executedResult, proposalView } from "../proposal-view.test-helper";
import type { ProposalDesk, ProposalDraft, ProposalWriter, VenueScope } from "../ports";
import { ProposalError, type ProposalView } from "../proposal";
import type { ModelMessage, ModelStep, ModelToolSpec, TurnContext, TurnModel, TurnTools } from "./ports";

/** Synthetic ids only. */
export const BUSINESS = "10000000-0000-0000-0000-000000000001";
export const VENUE = "20000000-0000-0000-0000-000000000001";
export const OTHER_VENUE = "20000000-0000-0000-0000-000000000002";
export const USER = "50000000-0000-0000-0000-000000000009";
export const CONVERSATION = "c0000000-0000-0000-0000-000000000001";
export { APPROVAL, PACKAGE };

export function turnContext(overrides: { capabilities?: string[]; turn?: number; maxToolCalls?: number; venueId?: string } = {}): TurnContext {
  return {
    version: 1,
    actor: { userId: USER, memberId: "m-1", role: "staff", capabilities: overrides.capabilities ?? ["can_receive"], grantRevision: "g-1" },
    place: { businessId: BUSINESS, venueId: overrides.venueId ?? VENUE, timezone: "UTC" },
    screen: { route: "/pilot/today" },
    conversation: { id: CONVERSATION, turn: overrides.turn ?? 1 },
    limits: { maxToolCalls: overrides.maxToolCalls ?? 4, maxRows: 50, canSeeCost: false },
    policyRevision: "p-1",
  };
}

type Script = ModelStep | unknown | Error;

/** Plays scripted steps in order and records what the model was shown. */
export function scriptedModel(script: readonly Script[]): TurnModel & { seen: ModelMessage[][] } {
  const seen: ModelMessage[][] = [];
  let index = 0;
  return {
    seen,
    async next({ messages }) {
      seen.push(messages);
      const step = script[Math.min(index, script.length - 1)];
      index += 1;
      if (step instanceof Error) throw step;
      return step as ModelStep;
    },
  };
}

export const FIND_PACKAGE: ModelToolSpec = { name: "catalog.find", description: "Find a wine package.", inputJsonSchema: { type: "object" } };

/** A read tool that answers with one synthetic package, or throws on request. */
export function fakeTools(behaviour: "ok" | "throw" | "bad-shape" = "ok"): TurnTools & { runs: { name: string; input: unknown }[] } {
  const runs: { name: string; input: unknown }[] = [];
  return {
    runs,
    list: () => [FIND_PACKAGE],
    async run(_context, name, input) {
      runs.push({ name, input });
      if (behaviour === "throw") throw new Error("lookup failed");
      if (behaviour === "bad-shape") return { rows: [] } as never;
      return {
        data: { approvalId: APPROVAL, packageId: PACKAGE, wine: "Sample Reserve 2019", packageKind: "bottle" },
        evidence: [{ kind: "package", id: PACKAGE, label: "Sample Reserve 2019, 750 ml", asOf: "2026-12-01T10:00:00Z" }],
        truncated: false,
      };
    },
  };
}

/**
 * One in-memory proposal store that is both the writer the turn gets and the
 * desk a person uses, with a stock counter so a test can see stock move only on
 * confirm and back on undo. Propose replays like 0170: the same id with the same
 * request returns the first proposal; a different request is a conflict.
 */
export function memoryProposals() {
  const rows = new Map<string, { view: ProposalView; scope: VenueScope; draft: ProposalDraft }>();
  const calls: { scope: VenueScope; draft: ProposalDraft }[] = [];
  const stock = { bottles: 0 };
  let failNext: Error | null = null;

  const find = (scope: VenueScope, id: string, digest: string) => {
    const row = rows.get(id);
    if (!row || row.scope.businessId !== scope.businessId || row.scope.venueId !== scope.venueId) throw new ProposalError("STOCK_PERMISSION_DENIED");
    if (row.view.digest !== digest) throw new ProposalError("AGENT_PROPOSAL_DIGEST_MISMATCH");
    return row;
  };
  const count = (draft: ProposalDraft) => (draft.kind === "receive.commit" ? Number(draft.payload.packageCount) : 0);

  const writer: ProposalWriter = {
    async propose(scope, draft) {
      calls.push({ scope: { ...scope }, draft: structuredClone(draft) });
      if (failNext) { const error = failNext; failNext = null; throw error; }
      const prior = rows.get(draft.id);
      if (prior) {
        const same = prior.scope.businessId === scope.businessId && prior.scope.venueId === scope.venueId
          && JSON.stringify(prior.draft) === JSON.stringify(draft);
        if (!same) throw new ProposalError("STOCK_OPERATION_CONFLICT");
        return prior.view;
      }
      const payload = draft.kind === "receive.commit" ? draft.payload : null;
      const base = proposalView();
      const view = proposalView({
        id: draft.id, kind: draft.kind, businessId: scope.businessId, venueId: scope.venueId,
        operationKey: payload?.operationKey ?? "60000000-0000-0000-0000-0000000000ff",
        digest: draft.id.replace(/-/g, "").padEnd(64, "0"),
        summary: { ...base.summary, approvalId: payload?.approvalId ?? null, packageId: payload?.packageId ?? null,
          packageCount: payload?.packageCount ?? null, sourceRef: payload?.sourceRef ?? null, hasCost: draft.kind !== "receive.commit" },
      });
      rows.set(draft.id, { view, scope: { ...scope }, draft: structuredClone(draft) });
      return view;
    },
  };

  const desk: ProposalDesk = {
    async list(scope) {
      return [...rows.values()].filter((row) => row.scope.venueId === scope.venueId).map((row) => row.view);
    },
    async confirm(scope, decision) {
      const row = find(scope, decision.proposalId, decision.digest);
      if (row.view.status !== "pending") throw new ProposalError("AGENT_PROPOSAL_CLOSED");
      stock.bottles += count(row.draft);
      row.view = proposalView({ ...row.view, status: "executed", undoEligible: true, canUndo: true, decidedAt: "2026-12-01T10:01:00Z", result: executedResult(),
        events: [...row.view.events, { kind: "executed", at: "2026-12-01T10:01:00Z" }] });
      return row.view;
    },
    async reject(scope, decision) {
      const row = find(scope, decision.proposalId, decision.digest);
      if (row.view.status !== "pending") throw new ProposalError("AGENT_PROPOSAL_CLOSED");
      row.view = proposalView({ ...row.view, status: "rejected", events: [...row.view.events, { kind: "rejected", at: "2026-12-01T10:01:00Z" }] });
      return row.view;
    },
    async undo(scope, request) {
      const row = find(scope, request.proposalId, request.digest);
      if (row.view.status !== "executed") throw new ProposalError("AGENT_PROPOSAL_NOT_EXECUTED");
      if (row.view.undoState === "undone") throw new ProposalError("AGENT_PROPOSAL_ALREADY_UNDONE");
      stock.bottles -= count(row.draft);
      row.view = proposalView({ ...row.view, undoState: "undone", undoEligible: false, canUndo: false, undoResult: executedResult("reverse"),
        events: [...row.view.events, { kind: "undone", at: "2026-12-01T10:02:00Z" }] });
      return row.view;
    },
    async readCost() {
      throw new ProposalError("STOCK_PERMISSION_DENIED");
    },
  };

  return { writer, desk, rows, calls, stock, failOnce(error: Error) { failNext = error; } };
}
