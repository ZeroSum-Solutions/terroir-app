import { APPROVAL, PACKAGE, executedResult, proposalView } from "../proposal-view.test-helper";
import type { ProposalDesk, ProposalDraft, ProposalWriter, VenueScope } from "../ports";
import { ProposalError, type ProposalView } from "../proposal";

/** Synthetic ids only. */
export const BUSINESS = "10000000-0000-0000-0000-000000000001";
export const OTHER_BUSINESS = "10000000-0000-0000-0000-000000000002";
export const VENUE = "20000000-0000-0000-0000-000000000001";
export const OTHER_VENUE = "20000000-0000-0000-0000-000000000002";
export const FOREIGN_VENUE = "20000000-0000-0000-0000-000000000003";
export const USER = "50000000-0000-0000-0000-000000000009";
export const MEMBER = "50000000-0000-0000-0000-00000000000a";
export const OTHER_USER = "50000000-0000-0000-0000-000000000019";
export const OTHER_MEMBER = "50000000-0000-0000-0000-00000000001a";
export const DRAFT = "d0000000-0000-0000-0000-000000000001";

/** Which business each venue belongs to (`public.venues`). */
const VENUES = new Map([[VENUE, BUSINESS], [OTHER_VENUE, BUSINESS], [FOREIGN_VENUE, OTHER_BUSINESS]]);

/** One `scope_grants` row: a whole business (`venueId: null`) or one venue. */
export type FakeGrant = { businessId: string; venueId: string | null; capabilities: readonly string[]; revoked?: boolean };
/** The signed-in person: auth user, ledger actor, whether the actor is enabled, and their grant rows. */
export type FakePerson = { authUserId: string; actorId: string; active: boolean; grants: readonly FakeGrant[] };
/** A 0164 private cost draft. */
export type FakeDraft = {
  id: string; businessId: string; venueId: string; actorId: string; authUserId: string; revision: number;
  state: "draft" | "prepared" | "recorded" | "abandoned";
  submission: { approvalId: string; packageId: string; packageCount: string; sourceRef: string; operationKey: string; cost: unknown };
};

/** A person with one business-wide grant row per capability list. */
export function fakePerson(rows: readonly (readonly string[])[], who: Partial<Omit<FakePerson, "grants">> = {}): FakePerson {
  return { authUserId: USER, actorId: MEMBER, active: true, ...who, grants: rows.map((capabilities) => ({ businessId: BUSINESS, venueId: null, capabilities })) };
}

/** The default person's prepared draft at revision 1. */
export function preparedDraft(overrides: Partial<FakeDraft> = {}): FakeDraft {
  return {
    id: DRAFT, businessId: BUSINESS, venueId: VENUE, actorId: MEMBER, authUserId: USER, revision: 1, state: "prepared",
    submission: { approvalId: APPROVAL, packageId: PACKAGE, packageCount: "6", sourceRef: "DEL-P", operationKey: "62000000-0000-0000-0000-000000000001", cost: { costMinor: "1200", currency: "USD" } },
    ...overrides,
  };
}

const PRIVATE_GRANT = ["can_receive", "enter_cost", "view_cost"];
/** Only typed uuid fields are uuids: 0170 casts them, so their case never matters. Free text is compared exactly. */
const uuid = (value: string) => value.toLowerCase();
const denied = () => new ProposalError("STOCK_PERMISSION_DENIED");

/** The fields 0170's replay compares (198-207), each in its stored form, compared one by one. */
type Binding = { kind: ProposalDraft["kind"]; agentRole: string; operationKey: string | null; approvalId: string | null;
  packageId: string | null; packageCount: string | null; sourceRef: string | null; draftId: string | null; revision: number | null };
const BINDING_FIELDS = ["kind", "agentRole", "operationKey", "approvalId", "packageId", "packageCount", "sourceRef", "draftId", "revision"] as const;
function bindingOf(draft: ProposalDraft): Binding {
  if (draft.kind === "receive.commit") {
    const { approvalId, packageId, packageCount, sourceRef, operationKey } = draft.payload;
    return { kind: draft.kind, agentRole: draft.agentRole, operationKey: uuid(operationKey), approvalId: uuid(approvalId), packageId: uuid(packageId),
      packageCount: String(BigInt(packageCount)), sourceRef, draftId: null, revision: null };
  }
  return { kind: draft.kind, agentRole: draft.agentRole, operationKey: null, approvalId: null, packageId: null, packageCount: null,
    sourceRef: null, draftId: uuid(draft.payload.draftId), revision: draft.payload.revision };
}
const sameBinding = (a: Binding, b: Binding) => BINDING_FIELDS.every((field) => a[field] === b[field]);

/** 0170 `pilot_agent_reject` (334): space-trimmed, 1 to 1,000 characters, no control characters. */
const validReason = (reason: unknown) => typeof reason === "string" && reason === reason.replace(/^ +| +$/g, "")
  && [...reason].length >= 1 && [...reason].length <= 1000 && !/[\u0000-\u001f\u007f-\u009f]/.test(reason);

/**
 * One in-memory proposal store that is both the writer the turn gets and the
 * desk a person uses, with a stock counter so a test sees stock move only on
 * confirm and back on undo. Every operation runs as the current person and
 * follows 0170 and 0164:
 * - authority (0164 `lock_receiving_authority`, 0170 167-181): a signed-in,
 *   enabled actor, a venue of that business; `can_receive` and `can_correct`
 *   from any covering grant row, the private grant (`can_receive`, `enter_cost`,
 *   `view_cost`) from ONE row;
 * - propose (212-263): the capability first, then replay (same id: same place,
 *   creator, auth user and binding, uuid fields compared as uuids, text
 *   exactly), then the caller's own prepared draft at that revision, then the
 *   pending-draft and live-operation-key indexes and recorded operation keys;
 * - confirm, reject, undo (183-193, 288-371): place, capability, prepared-cost
 *   creator and private grant, digest; a repeat confirm returns the stored
 *   outcome; a repeat reject returns the rejection before the reason check;
 *   undo needs `can_correct`, and the same undo key replays; an undo key that
 *   is already a recorded operation key at that place (the receive it would
 *   reverse, or an earlier undo) is STOCK_OPERATION_CONFLICT, as 0153's
 *   `pilot_commit_receipt` (565-569) raises it, and the proposal stays
 *   executed; a spent undo key is a recorded operation key for propose too;
 * - list (266-274, 74-83): the scope must be visible to the person (otherwise
 *   refused), rows of that business AND venue, prepared-cost rows only for
 *   their creator; `createdByMe` and `canUndo` (127-137) are the person's;
 * - the actor and auth user are compared as uuids, in any case;
 * - readCost (277-285): the private grant and the creator only.
 *
 * NOT MODELLED. Proven only by local RPC tests at integration:
 * - the digest of the frozen basis (the fake's digest is derived from the id);
 * - a stale basis on confirm (catalog edits, a withdrawn approval, 239 and 305),
 *   except that a recorded or changed prepared draft is stale here too;
 * - other failures inside the delegated writers (313-318, 365) and their exact
 *   codes; only the operation-key conflicts are modelled (a confirm whose key
 *   is already recorded becomes `failed` with STOCK_OPERATION_CONFLICT);
 * - moved, sold or opened bottles and prior reversals (`undo_eligible`, 356-363);
 * - real stock operation keys outside these proposals, transactions and locking.
 */
export function memoryProposals(initial: readonly string[] | FakePerson = ["can_receive", "can_correct"], seed: { drafts?: FakeDraft[] } = {}) {
  type Row = { view: ProposalView; binding: Binding; creatorActorId: string; creatorAuthUserId: string; draftId: string | null; cost: unknown; undoKey: string | null };
  const rows = new Map<string, Row>();
  const drafts = new Map((seed.drafts ?? [preparedDraft()]).map((draft) => [uuid(draft.id), { ...draft }]));
  const operations = new Set<string>();
  const calls: { scope: VenueScope; draft: ProposalDraft }[] = [];
  const stock = { bottles: 0 };
  /** 0170 reads the actor and auth user as uuids, so their case never matters. */
  const asPerson = (who: readonly string[] | FakePerson): FakePerson => {
    const whole = "grants" in who ? who : fakePerson([who as readonly string[]]);
    return { ...whole, authUserId: uuid(whole.authUserId), actorId: uuid(whole.actorId) };
  };
  let person: FakePerson | null = asPerson(initial);
  let failNext: Error | null = null;
  let clock = 0;

  /** The current person's covering grant rows for a place, or null when the person may not act there at all. */
  const covering = (businessId: string, venueId: string) => {
    if (!person) throw new ProposalError("STOCK_AUTH_REQUIRED");
    if (!person.active || VENUES.get(uuid(venueId)) !== uuid(businessId)) return null;
    return person.grants.filter((grant) => !grant.revoked && uuid(grant.businessId) === uuid(businessId)
      && (grant.venueId === null || uuid(grant.venueId) === uuid(venueId)));
  };
  const authority = (scope: VenueScope) => {
    const grants = covering(scope.businessId, scope.venueId);
    if (!grants || !person) throw denied();
    const any = (capability: string) => grants.some((grant) => grant.capabilities.includes(capability));
    return { actorId: person.actorId, authUserId: person.authUserId, canReceive: any("can_receive"), canCorrect: any("can_correct"),
      privateGrant: grants.some((grant) => PRIVATE_GRANT.every((capability) => grant.capabilities.includes(capability))) };
  };
  const createdBy = (row: Row, actorId: string, authUserId: string) => row.creatorActorId === actorId && row.creatorAuthUserId === authUserId;
  const prepared = (row: Row) => row.view.kind === "receive.commit_prepared_cost";
  /** `agent_internal.can_undo` for the current person. */
  const canUndo = (row: Row) => {
    if (!row.view.undoEligible || !person) return false;
    let held;
    try { held = authority({ businessId: row.view.businessId, venueId: row.view.venueId ?? "" }); } catch { return false; }
    return held.canCorrect && (!prepared(row) || (held.privateGrant && createdBy(row, held.actorId, held.authUserId)));
  };
  const present = (row: Row): ProposalView => ({ ...row.view, canUndo: canUndo(row), createdByMe: row.creatorActorId === person?.actorId });

  /** `agent_internal.authorize`: place, capability, prepared-cost creator and private grant, digest. */
  const authorize = (scope: VenueScope, id: string, digest: string, receiveCheck: boolean) => {
    const held = authority(scope);
    const row = rows.get(uuid(id));
    if (!row || row.view.businessId !== uuid(scope.businessId) || row.view.venueId !== uuid(scope.venueId)) throw denied();
    if (!prepared(row) && receiveCheck && !held.canReceive) throw denied();
    if (prepared(row) && (!held.privateGrant || !createdBy(row, held.actorId, held.authUserId))) throw denied();
    if (row.view.digest !== digest) throw new ProposalError("AGENT_PROPOSAL_DIGEST_MISMATCH");
    return { row, held };
  };
  const conflict = () => new ProposalError("STOCK_OPERATION_CONFLICT");
  const live = (row: Row) => row.view.status === "pending" || row.view.status === "executed";
  const event = (row: Row, kind: ProposalView["events"][number]["kind"]) => [...row.view.events, { kind, at: "2026-12-01T10:01:00Z" }];

  const writer: ProposalWriter = {
    async propose(scope, draft) {
      calls.push({ scope: { ...scope }, draft: structuredClone(draft) });
      if (failNext) { const error = failNext; failNext = null; throw error; }
      const held = authority(scope);
      if (draft.kind === "receive.commit" ? !held.canReceive : !held.privateGrant) throw denied();
      const businessId = uuid(scope.businessId);
      const venueId = uuid(scope.venueId);
      const key = uuid(draft.id);
      const binding = bindingOf(draft);
      const prior = rows.get(key);
      if (prior) {
        if (prior.view.businessId !== businessId || prior.view.venueId !== venueId || !createdBy(prior, held.actorId, held.authUserId)
          || !sameBinding(prior.binding, binding)) throw conflict();
        return present(prior);
      }
      let summary: { approvalId: string; packageId: string; packageCount: string; sourceRef: string; operationKey: string; cost: unknown };
      let draftId: string | null = null;
      if (draft.kind === "receive.commit") {
        summary = { ...draft.payload, approvalId: binding.approvalId!, packageId: binding.packageId!, operationKey: binding.operationKey!, cost: null };
      } else {
        const own = drafts.get(binding.draftId!);
        if (!own || uuid(own.actorId) !== held.actorId || uuid(own.authUserId) !== held.authUserId || uuid(own.businessId) !== businessId
          || uuid(own.venueId) !== venueId) throw denied();
        if (own.state !== "prepared" || own.revision !== draft.payload.revision) throw conflict();
        if ([...rows.values()].some((row) => row.draftId === binding.draftId && row.view.status === "pending")) throw conflict();
        draftId = binding.draftId;
        summary = { ...own.submission, operationKey: uuid(own.submission.operationKey) };
      }
      if ([...rows.values()].some((row) => live(row) && row.view.businessId === businessId && row.view.venueId === venueId && row.view.operationKey === summary.operationKey)
        || operations.has(`${businessId}/${venueId}/${summary.operationKey}`)) throw conflict();
      const base = proposalView();
      clock += 1;
      const view = proposalView({
        id: key, kind: draft.kind, businessId, venueId, agentRole: draft.agentRole, operationKey: summary.operationKey,
        digest: key.replace(/-/g, "").padEnd(64, "0"), createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0, clock)).toISOString(),
        summary: { ...base.summary, approvalId: summary.approvalId, packageId: summary.packageId, packageCount: summary.packageCount,
          sourceRef: summary.sourceRef, hasCost: summary.cost !== null },
      });
      const row: Row = { view, binding, creatorActorId: held.actorId, creatorAuthUserId: held.authUserId, draftId, cost: summary.cost, undoKey: null };
      rows.set(key, row);
      return present(row);
    },
  };

  const desk: ProposalDesk = {
    async list(scope) {
      const grants = covering(scope.businessId, scope.venueId);
      if (!grants || grants.length === 0 || !person) throw denied();
      const me = person;
      return [...rows.values()]
        .filter((row) => row.view.businessId === uuid(scope.businessId) && row.view.venueId === uuid(scope.venueId)
          && (!prepared(row) || createdBy(row, me.actorId, me.authUserId)))
        .sort((a, b) => b.view.createdAt.localeCompare(a.view.createdAt) || a.view.id.localeCompare(b.view.id))
        .slice(0, 100).map(present);
    },
    async confirm(scope, decision) {
      const { row } = authorize(scope, decision.proposalId, decision.digest, true);
      if (["executed", "stale", "failed"].includes(row.view.status)) return present(row);
      if (row.view.status !== "pending") throw new ProposalError("AGENT_PROPOSAL_CLOSED");
      const own = row.draftId ? drafts.get(row.draftId) : null;
      if (own && (own.state !== "prepared" || own.revision !== row.binding.revision)) {
        row.view = proposalView({ ...row.view, status: "stale", decidedAt: "2026-12-01T10:01:00Z", events: event(row, "stale") });
        return present(row);
      }
      // The receive is a stock operation: a key already recorded at this place (an undo may have spent it) conflicts
      // in 0153 (565-569), and 0170 (313-318) records that refusal as a failed proposal. Stock does not move.
      const operation = `${row.view.businessId}/${row.view.venueId}/${row.view.operationKey}`;
      if (operations.has(operation)) {
        row.view = proposalView({ ...row.view, status: "failed", failureCode: "STOCK_OPERATION_CONFLICT", decidedAt: "2026-12-01T10:01:00Z",
          events: event(row, "failed") });
        return present(row);
      }
      stock.bottles += Number(row.view.summary.packageCount);
      if (own) own.state = "recorded";
      operations.add(operation);
      row.view = proposalView({ ...row.view, status: "executed", undoEligible: true, decidedAt: "2026-12-01T10:01:00Z",
        result: executedResult(), events: event(row, "executed") });
      return present(row);
    },
    async reject(scope, decision) {
      const { row } = authorize(scope, decision.proposalId, decision.digest, true);
      if (row.view.status === "rejected") return present(row);
      if (row.view.status !== "pending") throw new ProposalError("AGENT_PROPOSAL_CLOSED");
      if (!validReason(decision.reason)) throw new ProposalError("STOCK_COMMAND_INVALID");
      row.view = proposalView({ ...row.view, status: "rejected", decidedAt: "2026-12-01T10:01:00Z", events: event(row, "rejected") });
      return present(row);
    },
    async undo(scope, request) {
      const { row, held } = authorize(scope, request.proposalId, request.digest, false);
      if (!held.canCorrect) throw denied();
      if (!request.undoKey) throw new ProposalError("STOCK_COMMAND_INVALID");
      const undoKey = uuid(request.undoKey);
      if (row.view.undoState === "undone") {
        if (row.undoKey === undoKey) return present(row);
        throw new ProposalError("AGENT_PROPOSAL_ALREADY_UNDONE");
      }
      if (row.view.status !== "executed") throw new ProposalError("AGENT_PROPOSAL_NOT_EXECUTED");
      // The reversal is a stock operation: a key already spent at this place with another payload conflicts (0153 565-569).
      const operation = `${row.view.businessId}/${row.view.venueId}/${undoKey}`;
      if (operations.has(operation)) throw conflict();
      operations.add(operation);
      stock.bottles -= Number(row.view.summary.packageCount);
      row.undoKey = undoKey;
      row.view = proposalView({ ...row.view, undoState: "undone", undoEligible: false, undoResult: executedResult("reverse"),
        events: [...row.view.events, { kind: "undone", at: "2026-12-01T10:02:00Z" }] });
      return present(row);
    },
    async readCost(scope, proposalId) {
      const held = authority(scope);
      if (!held.privateGrant) throw denied();
      const row = rows.get(uuid(proposalId));
      if (!row || row.view.businessId !== uuid(scope.businessId) || row.view.venueId !== uuid(scope.venueId)
        || !createdBy(row, held.actorId, held.authUserId)) throw denied();
      return { version: 1, id: row.view.id, cost: structuredClone(row.cost) as never };
    },
  };

  return {
    writer, desk, rows, calls, stock, drafts,
    failOnce(error: Error) { failNext = error; },
    /** Swap the person at the desk: a capability list (one business-wide row, same person), a whole person, or signed out. */
    actAs(who: readonly string[] | FakePerson | null) { person = who === null ? null : asPerson(who); },
  };
}
