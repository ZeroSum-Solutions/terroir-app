import { APPROVAL, PACKAGE, executedResult, proposalView } from "../proposal-view.test-helper";
import type { ProposalDesk, ProposalDraft, ProposalWriter, VenueScope } from "../ports";
import { ProposalError, type ProposalView } from "../proposal";
import type { ModelMessage, ModelStep, ModelToolSpec, TurnContext, TurnModel, TurnTools } from "./ports";

/** Synthetic ids only. */
export const BUSINESS = "10000000-0000-0000-0000-000000000001";
export const VENUE = "20000000-0000-0000-0000-000000000001";
export const OTHER_VENUE = "20000000-0000-0000-0000-000000000002";
export const USER = "50000000-0000-0000-0000-000000000009";
export const MEMBER = "50000000-0000-0000-0000-00000000000a";
export const CONVERSATION = "c0000000-0000-0000-0000-000000000001";
export { APPROVAL, PACKAGE };

export function turnContext(overrides: { capabilities?: string[]; turn?: number; maxToolCalls?: number; venueId?: string } = {}): TurnContext {
  return {
    version: 1,
    actor: { userId: USER, memberId: MEMBER, role: "staff", capabilities: overrides.capabilities ?? ["can_receive"], grantRevision: "g-1" },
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

/** Tools with a custom `run` (and optionally `list`), for fault and mutation cases. */
export function toolsRunning(
  run: (context: TurnContext, name: string, input: unknown) => unknown,
  list: (context: TurnContext) => ModelToolSpec[] = () => [FIND_PACKAGE],
): TurnTools {
  return { list, run: async (context, name, input) => run(context, name, input) as Awaited<ReturnType<TurnTools["run"]>> };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 0170 compares uuid values, not text: lowercase every uuid-shaped string before comparing. */
function canonical<T>(value: T): T {
  if (typeof value === "string") return (UUID.test(value) ? value.toLowerCase() : value) as T;
  if (Array.isArray(value)) return value.map(canonical) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, canonical(child)])) as T;
  return value;
}

const PRIVATE_GRANT = ["can_receive", "enter_cost", "view_cost"];

/**
 * One in-memory proposal store that is both the writer the turn gets and the
 * desk a person uses, with a stock counter so a test can see stock move only on
 * confirm and back on undo. It follows 0170:
 * - propose replays: the same id with the same request (uuid values compared,
 *   not text) returns the first proposal; a different one is
 *   `STOCK_OPERATION_CONFLICT`;
 * - every decision first runs `agent_internal.authorize` (183-192): the
 *   proposal's place, then `can_receive` for a costless proposal or the private
 *   grant (`can_receive`, `enter_cost`, `view_cost` on one grant) for a
 *   prepared-cost one, then the digest. Confirm (294) and reject pass the
 *   person's `can_receive`; undo (348-349) passes true and then needs
 *   `can_correct`;
 * - a repeated confirm returns the stored outcome; only a rejection closes it;
 * - the same undo key replays the stored undo; another key is
 *   `AGENT_PROPOSAL_ALREADY_UNDONE`;
 * - `canUndo` is `agent_internal.can_undo` (127-137) for the person at the desk.
 * `actAs` swaps the person at the desk (one covering grant's capabilities).
 */
export function memoryProposals(initial: readonly string[] = ["can_receive", "can_correct"]) {
  type Row = { view: ProposalView; scope: VenueScope; draft: ProposalDraft; undoKey: string | null };
  const rows = new Map<string, Row>();
  const calls: { scope: VenueScope; draft: ProposalDraft }[] = [];
  const stock = { bottles: 0 };
  let person = new Set(initial);
  let failNext: Error | null = null;

  const has = (capability: string) => person.has(capability);
  const privateGrant = () => PRIVATE_GRANT.every(has);
  /** The view as `agent_internal.view` builds it for the person at the desk. */
  const present = (row: Row): ProposalView => ({ ...row.view,
    canUndo: row.view.undoEligible && has("can_correct") && (row.draft.kind !== "receive.commit_prepared_cost" || privateGrant()) });

  const authorize = (scope: VenueScope, id: string, digest: string, canReceive: boolean): Row => {
    const row = rows.get(canonical(id));
    if (!row || row.scope.businessId !== canonical(scope.businessId) || row.scope.venueId !== canonical(scope.venueId)) {
      throw new ProposalError("STOCK_PERMISSION_DENIED");
    }
    if (row.draft.kind === "receive.commit" && !canReceive) throw new ProposalError("STOCK_PERMISSION_DENIED");
    if (row.draft.kind === "receive.commit_prepared_cost" && !privateGrant()) throw new ProposalError("STOCK_PERMISSION_DENIED");
    if (row.view.digest !== digest) throw new ProposalError("AGENT_PROPOSAL_DIGEST_MISMATCH");
    return row;
  };
  const count = (draft: ProposalDraft) => (draft.kind === "receive.commit" ? Number(draft.payload.packageCount) : 0);

  const writer: ProposalWriter = {
    async propose(scope, draft) {
      calls.push({ scope: { ...scope }, draft: structuredClone(draft) });
      if (failNext) { const error = failNext; failNext = null; throw error; }
      const key = canonical(draft.id);
      const asked = { scope: canonical(scope), draft: canonical(draft) };
      const prior = rows.get(key);
      if (prior) {
        if (JSON.stringify({ scope: prior.scope, draft: prior.draft }) !== JSON.stringify(asked)) throw new ProposalError("STOCK_OPERATION_CONFLICT");
        return present(prior);
      }
      const payload = asked.draft.kind === "receive.commit" ? asked.draft.payload : null;
      const base = proposalView();
      const view = proposalView({
        id: key, kind: draft.kind, businessId: asked.scope.businessId, venueId: asked.scope.venueId,
        operationKey: payload?.operationKey ?? "60000000-0000-0000-0000-0000000000ff",
        digest: key.replace(/-/g, "").padEnd(64, "0"),
        summary: { ...base.summary, approvalId: payload?.approvalId ?? null, packageId: payload?.packageId ?? null,
          packageCount: payload?.packageCount ?? null, sourceRef: payload?.sourceRef ?? null, hasCost: draft.kind !== "receive.commit" },
      });
      const row: Row = { view, scope: asked.scope, draft: asked.draft, undoKey: null };
      rows.set(key, row);
      return present(row);
    },
  };

  const desk: ProposalDesk = {
    async list(scope) {
      return [...rows.values()].filter((row) => row.scope.venueId === canonical(scope.venueId)).map(present);
    },
    async confirm(scope, decision) {
      const row = authorize(scope, decision.proposalId, decision.digest, has("can_receive"));
      if (["executed", "stale", "failed"].includes(row.view.status)) return present(row);
      if (row.view.status !== "pending") throw new ProposalError("AGENT_PROPOSAL_CLOSED");
      stock.bottles += count(row.draft);
      row.view = proposalView({ ...row.view, status: "executed", undoEligible: true, decidedAt: "2026-12-01T10:01:00Z",
        result: executedResult(), events: [...row.view.events, { kind: "executed", at: "2026-12-01T10:01:00Z" }] });
      return present(row);
    },
    async reject(scope, decision) {
      const row = authorize(scope, decision.proposalId, decision.digest, has("can_receive"));
      if (row.view.status !== "pending") throw new ProposalError("AGENT_PROPOSAL_CLOSED");
      row.view = proposalView({ ...row.view, status: "rejected", events: [...row.view.events, { kind: "rejected", at: "2026-12-01T10:01:00Z" }] });
      return present(row);
    },
    async undo(scope, request) {
      const row = authorize(scope, request.proposalId, request.digest, true);
      if (!has("can_correct")) throw new ProposalError("STOCK_PERMISSION_DENIED");
      const undoKey = canonical(request.undoKey);
      if (row.view.undoState === "undone") {
        if (row.undoKey === undoKey) return present(row);
        throw new ProposalError("AGENT_PROPOSAL_ALREADY_UNDONE");
      }
      if (row.view.status !== "executed") throw new ProposalError("AGENT_PROPOSAL_NOT_EXECUTED");
      stock.bottles -= count(row.draft);
      row.undoKey = undoKey;
      row.view = proposalView({ ...row.view, undoState: "undone", undoEligible: false, undoResult: executedResult("reverse"),
        events: [...row.view.events, { kind: "undone", at: "2026-12-01T10:02:00Z" }] });
      return present(row);
    },
    async readCost() {
      throw new ProposalError("STOCK_PERMISSION_DENIED");
    },
  };

  return {
    writer, desk, rows, calls, stock,
    failOnce(error: Error) { failNext = error; },
    actAs(capabilities: readonly string[]) { person = new Set(capabilities); },
  };
}
