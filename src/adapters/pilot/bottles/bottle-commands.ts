import { z } from "zod";

import {
  bottleIdSchema, bottleReceiptSchema, bottleStateSchema, BOTTLES_VIEWS, isBottlesRefusal, isStockCommand, matchBottleReceipt,
  type BottleReceipt, type BottleRequest, type BottlesAnswer, type BottlesRefusalCode, type StockCommand,
} from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { callMember, MemberCallFailed, type MemberRpc } from "@/lib/pilot/member-rpc";

/** What the database can do with a bottle so far. The other commands of the port have no function yet. */
export type StockRequest = BottleRequest & { command: StockCommand };
export const isStockRequest = (request: BottleRequest): request is StockRequest => isStockCommand(request.command);
type OutCommand = Extract<StockCommand, { kind: "take_out" | "put_back" }>;
const isOut = (command: StockCommand): command is OutCommand => command.kind === "take_out" || command.kind === "put_back";
/** The commands of the stock ledger that restaurants use too. */
type ServiceCommand = Exclude<StockCommand, OutCommand>;

/** One row by its id, as the person's own token may see it, or null. */
export type OwnRow = (table: "physical_bottles" | "personal_contexts", columns: string, id: string) => PromiseLike<{ data: unknown; error: unknown }>;

/** What the ledger (0155, 0187) raises, in the words of the port. Any other fault leaves the outcome unknown. */
const LEDGER: Readonly<Record<string, BottlesRefusalCode>> = {
  PHYSICAL_PERMISSION_DENIED: "BOTTLES_SERVICE_OFF",
  PHYSICAL_OPERATION_CONFLICT: "BOTTLES_KEY_CONFLICT",
  PHYSICAL_REVERSAL_INVALID: "BOTTLES_UNDO_UNAVAILABLE",
  PHYSICAL_STALE_STATE: "BOTTLES_CHANGED",
  PHYSICAL_IDENTITY_MISMATCH: "BOTTLES_CHANGED",
  PHYSICAL_BOTTLE_NOT_SEALED: "BOTTLES_CHANGED",
  PHYSICAL_BOTTLE_NOT_OPEN: "BOTTLES_CHANGED",
  PHYSICAL_INSUFFICIENT_VOLUME: "BOTTLES_CHANGED",
  PHYSICAL_EXPLICIT_WASTE_REQUIRED: "BOTTLES_CHANGED",
};

/** Any id that the port takes and PostgreSQL gives. `z.uuid()` refuses some of them, and a receipt that is refused looks unsaved. */
const id = bottleIdSchema;
const bottleRow = z.strictObject({ owner_tenant_id: id, lot_id: id, wine_id: id, captured_capacity_ml: z.number().int().positive() });
const contextRow = z.strictObject({ owner_actor_id: id });
/** None of these ever changes, so a retry builds the same command. */
type Facts = { tenantId: string; lotId: string; wineId: string; capturedCapacityMl: number; actorId: string };

/** The ledger's command has exactly these fields, in the order in which its receipt repeats them. `after` is what the bottle must hold when it is done. */
function ledgerCommand(operationKey: string, command: ServiceCommand, { tenantId, lotId, wineId, capturedCapacityMl, actorId }: Facts) {
  const of = (expectedStatus: "sealed" | "open", expectedRemainingMl: number, more: Record<string, unknown>, status: "open" | "closed", remainingMl: number) => ({
    sent: {
      version: 1, operationKey, actorId, tenantId, venueId: null, bottleId: command.bottleId, lotId, wineId, capturedCapacityMl,
      expectedVersion: command.expectedVersion, expectedRemainingMl, expectedStatus, kind: command.kind, ...more,
    },
    after: { status, remainingMl, version: command.expectedVersion + 1 },
  });
  switch (command.kind) {
    case "open": return of("sealed", capturedCapacityMl, { preservationMethod: command.preservation }, "open", capturedCapacityMl);
    case "pour": return of("open", command.remainingMl, { amountMl: command.amountMl }, "open", command.remainingMl - command.amountMl);
    case "waste": return of("open", command.remainingMl, { amountMl: command.amountMl, reason: command.reason }, "open", command.remainingMl - command.amountMl);
    case "close": return of("open", 0, {}, "closed", 0);
    case "undo": return of("open", command.remainingMl, { reversalOfOperationKey: command.undoesKey, restoreMl: command.amountMl, confirmsSameBottlePresent: true },
      "open", command.remainingMl + command.amountMl);
  }
}

/** The ledger's receipt for a bottle without a venue. */
const ledgerReceipt = z.object({
  version: z.literal(1), kind: z.literal("physical_service"), actorId: id, tenantId: id, venueId: z.null(), operationKey: id,
  canonicalPayload: z.string(), eventId: id, replayed: z.boolean(),
  postState: z.object({
    tenantId: id, venueId: z.null(), bottleId: id, lotId: id, wineId: id, capturedCapacityMl: z.number().int(),
    status: z.string(), remainingMl: z.number().int(), stateVersion: z.number().int(),
  }),
});

/**
 * Opens, pours, throws away, finishes and undoes for one person, through the ledger that restaurants use too, and takes a sealed
 * bottle out or puts it back. `rpc` and `row` carry their token, from which the database reads who they are, and `accountId` is its owner.
 */
export function createBottleCommands({ accountId, rpc, row }: { accountId: string; rpc: MemberRpc; row: OwnRow }) {
  /** Whose bottle it is and what never changes about it. Nothing is written here, so a fault means that nothing was. */
  async function factsOf(bottleId: string): Promise<BottlesAnswer<Facts>> {
    try {
      const history = await callMember(rpc, "read_personal_bottle_history", { p_bottle_id: bottleId },
        BOTTLES_VIEWS.bottle.refine(({ bottle }) => bottle.bottleId === bottleId), isBottlesRefusal);
      if (!history.ok) {
        if (isBottlesRefusal(history.code)) return { ok: false, refusal: history.code };
        throw new TypeError("Not a refusal of this read.");
      }
      const found = bottleRow.parse(await only(row("physical_bottles", "owner_tenant_id,lot_id,wine_id,captured_capacity_ml", bottleId)));
      const { owner_actor_id: actorId } = contextRow.parse(await only(row("personal_contexts", "owner_actor_id", found.owner_tenant_id)));
      return { ok: true, value: { tenantId: found.owner_tenant_id, lotId: found.lot_id, wineId: found.wine_id, capturedCapacityMl: found.captured_capacity_ml, actorId } };
    } catch (error) {
      throw new MemberCallFailed("the bottle could not be read", { cause: error instanceof MemberCallFailed ? error.cause : error, nothingDone: true });
    }
  }

  /** The function (0227) finds whose bottle it is by itself, takes the port's command and gives the port's receipt. */
  async function outOrBack(request: StockRequest): Promise<BottlesAnswer<BottleReceipt>> {
    const result = await callMember(rpc, "take_out_personal_bottle", { p_operation_key: request.operationKey, p_command: request.command },
      bottleReceiptSchema.refine((receipt) => matchBottleReceipt(request, receipt) !== null), isBottlesRefusal);
    if (result.ok) return result;
    if (isBottlesRefusal(result.code)) return { ok: false, refusal: result.code };
    throw new MemberCallFailed("not a refusal of this command");
  }

  return {
    async run(request: StockRequest): Promise<BottlesAnswer<BottleReceipt>> {
      if (request.accountId !== accountId) return { ok: false, refusal: ACCOUNT_CHANGED };
      const { operationKey, command } = request;
      if (isOut(command)) return outOrBack(request);
      const read = await factsOf(command.bottleId);
      if (!read.ok) return read;
      const facts = read.value;
      const { sent, after } = ledgerCommand(operationKey, command, facts);
      const result = await callMember(rpc, "pilot_commit_physical_service",
        { p_tenant_id: facts.tenantId, p_venue_id: null, p_operation_key: operationKey, p_command: sent },
        ledgerReceipt.refine(({ postState: post, ...receipt }) => receipt.operationKey === operationKey && receipt.canonicalPayload === JSON.stringify(sent) && receipt.actorId === facts.actorId
          && receipt.tenantId === facts.tenantId && post.tenantId === facts.tenantId && post.bottleId === command.bottleId && post.lotId === facts.lotId
          && post.wineId === facts.wineId && post.capturedCapacityMl === facts.capturedCapacityMl
          && post.status === after.status && post.remainingMl === after.remainingMl && post.stateVersion === after.version),
        (code) => Object.hasOwn(LEDGER, code));
      if (!result.ok) {
        if (Object.hasOwn(LEDGER, result.code)) return { ok: false, refusal: LEDGER[result.code] };
        throw new MemberCallFailed("not a refusal of the ledger");
      }
      return { ok: true, value: bottleReceiptSchema.parse({
        version: 1, operationKey, replayed: result.value.replayed, command, entryId: result.value.eventId, state: bottleStateSchema.parse(after),
      }) };
    },
  };
}

async function only(asked: ReturnType<OwnRow>): Promise<unknown> {
  const { data, error } = await asked;
  if (error) throw error;
  return data;
}
