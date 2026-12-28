import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

import {
  BOTTLES_PAGE_LIMIT, bottleRequestSchema, bottlesQuerySchema, claimIsAhead, CLAIMS_MAX, isStockCommand, orderHistory, stateAfter,
  type BottleReceipt, type BottleRequest, type BottlesAnswer, type BottlesPort, type BottlesQuery, type BottlesRead, type ClaimCommand,
  type HistoryEntry, type OwnBottle, type StockCommand, type YearCommand,
} from "./port";

/**
 * The Bottles port in memory, for tests and local screens until the migration is connected. It follows the rules that `port.ts`
 * gives the database, and does what the collection page and Storage do to a bottle. It is never a production adapter.
 *
 * It is simpler than the database in this: a person has one collection, which stays open to them. It knows no vintages of a wine
 * page and no merged pages, takes the caller's word that a slot is free, makes no counts, and its clock never goes back.
 */

/** The fake reads an account again on every call, so a test can change it. */
export type FakeAccount = {
  accountId: string;
  /** Null for an account that never had an actor. */
  actorId: string | null;
  turnedOff?: boolean;
  /** True unless a test says otherwise. */
  canService?: boolean;
};
type Entry<K extends HistoryEntry["kind"]> = Extract<HistoryEntry, { kind: K }>;
type Place = OwnBottle["place"];
type Slot = NonNullable<OwnBottle["slot"]>;
/** The rows of one claim, oldest first. Each one replaces the one before. */
type Told = { rows: Entry<"claim">["earlier"]; takenBackAt: string | null };
/** `typed`: what the wine was called when it was first added, which stands for its id. */
type Bottle = Omit<OwnBottle, "canService"> & { owner: string; typed: string; recorded: Exclude<HistoryEntry, { kind: "claim" }>[]; claims: Told[] };
export type NewBottles = Pick<OwnBottle, "wine" | "place"> & { capacityMl?: number; count?: number; note?: string; page?: OwnBottle["page"] };

export type FakeBottles = {
  /** The port for one signed-in account, or for a visitor. */
  as(accountId: string | null): BottlesPort;
  /** Adds bottles together, as the collection page does. Answers their ids. The same words and size stand for the same saved wine, which keeps the year as it was corrected. In the ledger the same words typed anew are another wine. */
  add(actorId: string, bottles: NewBottles): string[];
  /** Moves a sealed bottle, as the collection page does. */
  move(bottleId: string, to: Place): void;
  /** Storage puts a sealed bottle in a slot, or takes it out for its owner. */
  put(bottleId: string, slot: Slot | null): void;
  retire(bottleId: string): void;
  /** `bottle_history_items`. */
  historyItems(actorId: string, bottleId: string, entryIds: readonly string[]): BottlesAnswer<HistoryEntry[]>;
};

const refuse = (refusal: Extract<BottlesAnswer<never>, { ok: false }>["refusal"]) => ({ ok: false, refusal }) as const;
/** What is handed out is a copy, so nobody can change what is stored. */
const give = <T>(value: T): { ok: true; value: T } => ({ ok: true, value: structuredClone(value) });
const byId = (one: { bottleId: string }, other: { bottleId: string }) => (one.bottleId < other.bottleId ? -1 : one.bottleId > other.bottleId ? 1 : 0);
const STATUSES = ["open", "sealed", "closed"] as const;

function historyOf({ recorded, claims }: Bottle): HistoryEntry[] {
  const said = claims.map(({ rows, takenBackAt }): Entry<"claim"> =>
    ({ kind: "claim", ...rows[rows.length - 1], takenBackAt, earlier: rows.slice(0, -1) }));
  return orderHistory([...recorded, ...said]);
}

export function createFakeBottles({ accounts, now = () => Date.now() }: { accounts: readonly FakeAccount[]; now?(): number }): FakeBottles {
  const bottles = new Map<string, Bottle>();
  const receipts = new Map<string, BottleReceipt>();
  const cursors = new Map<string, { read: string; last: unknown }>();

  /** The database answers microseconds. No two commands share one here, as Storage promises for its rows. */
  let micros = 0;
  const at = () => {
    micros = Math.max(Math.round(now() * 1000), micros + 1);
    return new Date(Math.floor(micros / 1000)).toISOString().replace("Z", `${String(micros % 1000).padStart(3, "0")}Z`);
  };
  const row = (time = at()) => ({ entryId: crypto.randomUUID(), at: time });
  const ownBottle = (actorId: string | null, bottleId: string) => {
    const bottle = bottles.get(bottleId);
    return bottle && bottle.owner === actorId ? bottle : null;
  };
  /** The stored bottle, for what other lanes do. They check first, so a wrong id is a fault. */
  function stored(bottleId: string): Bottle {
    const bottle = bottles.get(bottleId);
    if (!bottle || bottle.gone) throw new Error("no such bottle");
    return bottle;
  }

  /**
   * A place is read under the name it has now, also on old lines. The name that came last counts.
   * A place comes here with its whole path and without the ids above it, so a new name does not reach the places inside it.
   */
  function rename(owner: string, { locationId, path }: Place): void {
    const all = [...bottles.values()].filter((bottle) => bottle.owner === owner).flatMap(({ place, recorded }) => [place, ...recorded.flatMap((entry) =>
      (entry.kind === "added" ? [entry.place] : entry.kind === "move" ? [entry.from, entry.to] : []))]);
    for (const place of all) if (place.locationId === locationId) place.path = [...path];
  }

  /** A `slot_events` row, when the bottle is in a slot. */
  function leave(bottle: Bottle, reason: Entry<"left">["reason"], time?: string): void {
    if (!bottle.slot) return;
    bottle.recorded = [...bottle.recorded, { kind: "left", ...row(time), version: bottle.state.version, ...bottle.slot, reason }];
    bottle.slot = null;
  }

  function entryOf(command: StockCommand, state: OwnBottle["state"], operationKey: string, undoes: string): Bottle["recorded"][number] {
    const step = { ...row(), version: state.version };
    if (command.kind === "open") return { kind: "open", ...step, preservation: command.preservation };
    if (command.kind === "close") return { kind: "close", ...step };
    if (command.kind === "take_out") return { kind: "take_out", ...step, operationKey, undone: false, reason: command.reason, note: command.note };
    if (command.kind === "put_back") return { kind: "put_back", ...step, undoes };
    const drawn = { ...step, amountMl: command.amountMl, remainingMl: state.remainingMl };
    if (command.kind === "undo") return { kind: "undo", ...drawn, undoes };
    return command.kind === "pour" ? { kind: "pour", ...drawn, operationKey, undone: false }
      : { kind: "waste", ...drawn, operationKey, undone: false, reason: command.reason };
  }

  /** `pilot_commit_physical_service` and `take_out_personal_bottle`, in the order in which they check. */
  function commitStock(bottle: Bottle, operationKey: string, command: StockCommand): BottlesAnswer<BottleReceipt> {
    const { state } = bottle;
    const seen = command.expectedVersion === state.version && (!("remainingMl" in command) || command.remainingMl === state.remainingMl);
    if (!seen || (bottle.gone && command.kind !== "put_back")) return refuse("BOTTLES_CHANGED");
    const drawn = bottle.recorded.find((entry): entry is Entry<"pour" | "waste"> => (entry.kind === "pour" || entry.kind === "waste")
      && command.kind === "undo" && entry.operationKey === command.undoesKey);
    if (command.kind === "undo" && state.status === "open" && (!drawn || drawn.undone || drawn.amountMl !== command.amountMl)) {
      return refuse("BOTTLES_UNDO_UNAVAILABLE");
    }
    // While a bottle is gone, no event comes after its last one.
    const out = bottle.recorded.find((entry): entry is Entry<"take_out"> => entry.kind === "take_out" && command.kind === "put_back"
      && entry.operationKey === command.undoesKey && entry.version === state.version);
    if (command.kind === "put_back" && bottle.gone && state.status === "sealed" && !out) return refuse("BOTTLES_UNDO_UNAVAILABLE");
    const after = stateAfter(bottle, command);
    if (!after) return refuse("BOTTLES_CHANGED");
    const undone = drawn ?? out;
    if (undone) undone.undone = true;
    const entry = entryOf(command, after, operationKey, undone?.entryId ?? "");
    bottle.recorded = [...bottle.recorded, entry];
    bottle.state = after;
    bottle.gone = command.kind === "take_out";
    if (bottle.gone) leave(bottle, "retired");
    if (command.kind === "open") leave(bottle, "opened");
    return give({ version: 1, operationKey, replayed: false, command, entryId: entry.entryId, state: after });
  }

  /** `record_bottle_claim`, after the key and the bottle were found. */
  function recordClaim(bottle: Bottle, operationKey: string, command: ClaimCommand): BottlesAnswer<BottleReceipt> {
    const told = command.kind === "add_claim" ? { rows: [], takenBackAt: null }
      : bottle.claims.find(({ rows }) => rows[rows.length - 1].entryId === command.entryId);
    if (!told || told.takenBackAt !== null) return refuse("BOTTLES_CLAIM_CHANGED");
    const written = row();
    if (command.kind === "take_back_claim") told.takenBackAt = written.at;
    else {
      if (bottle.claims.reduce((count, { rows }) => count + rows.length, 0) >= CLAIMS_MAX) return refuse("BOTTLES_CLAIMS_FULL");
      if (claimIsAhead(command.claim.when, new Date(now()))) return refuse("BOTTLES_DATE_AHEAD");
      told.rows = [...told.rows, { ...written, said: command.claim }];
      if (command.kind === "add_claim") bottle.claims = [...bottle.claims, told];
    }
    return give({ version: 1, operationKey, replayed: false, command, entryId: written.entryId, state: null });
  }

  const sameWine = (bottle: Bottle) => [...bottles.values()].filter(({ owner, typed }) => owner === bottle.owner && typed === bottle.typed);

  /** `correct_personal_wine_year`, after the key and the bottle were found. */
  function correctYear(bottle: Bottle, operationKey: string, command: YearCommand): BottlesAnswer<BottleReceipt> {
    const { vintageKind, vintageYear, seen } = command;
    const before = { vintageKind: bottle.wine.vintageKind, vintageYear: bottle.wine.vintageYear };
    if (seen.vintageKind !== before.vintageKind || seen.vintageYear !== before.vintageYear) return refuse("BOTTLES_CHANGED");
    if (claimIsAhead(vintageYear === null ? null : String(vintageYear), new Date(now()))) return refuse("BOTTLES_DATE_AHEAD");
    const after = { vintageKind, vintageYear }, written = row(), all = sameWine(bottle);
    for (const one of all) {
      one.wine = { ...one.wine, ...after };
      one.recorded = [...one.recorded, { kind: "year", ...written, before, after }];
      // The fake knows no vintages of a page, so it only lets go of the old one.
      if (one.page) one.page = { ...one.page, editionId: null };
    }
    return give({ version: 1, operationKey, replayed: false, command, entryId: written.entryId, state: null, bottles: all.length });
  }

  function run({ actorId, canService }: FakeAccount, { operationKey, command }: BottleRequest): BottlesAnswer<BottleReceipt> {
    const stock = isStockCommand(command), isYear = command.kind === "correct_year";
    // An actor has one collection here, so the ledger's keys, which are the collection's, are the actor's.
    const key = `${actorId}/${stock || isYear ? "ledger" : "claim"}/${operationKey}`;
    const known = receipts.get(key);
    const bottle = ownBottle(actorId, command.bottleId);
    // The ledger's keys belong to the bottle's collection, so whose bottle it is comes first.
    const isLedgers = stock && command.kind !== "take_out" && command.kind !== "put_back";
    if ((stock || isYear) && !bottle) return refuse("BOTTLES_NOT_FOUND");
    if (isLedgers && canService === false) return refuse("BOTTLES_SERVICE_OFF");
    if (known) return JSON.stringify(known.command) === JSON.stringify(command) ? give({ ...known, replayed: true }) : refuse("BOTTLES_KEY_CONFLICT");
    if (!bottle) return refuse("BOTTLES_NOT_FOUND");
    const answer = stock ? commitStock(bottle, operationKey, command) : isYear ? correctYear(bottle, operationKey, command) : recordClaim(bottle, operationKey, command);
    if (answer.ok) receipts.set(key, structuredClone(answer.value));
    return answer;
  }

  /** One page of `rows`, or null when `after` is not from this `read`. The last row of the page before stands where it stood then. */
  function page<T>(read: string, rows: T[], idOf: (row: T) => string, order: (rows: T[]) => T[], after?: string): { rows: T[]; next: string | null } | null {
    const from = after === undefined ? null : cursors.get(after);
    if (from === undefined || (from && from.read !== read)) return null;
    const last = from ? [from.last as T] : [];
    const isLast = (one: T) => last.some((other) => idOf(one) === idOf(other));
    const ordered = order([...rows.filter((one) => !isLast(one)), ...last]);
    const rest = ordered.slice(ordered.findIndex(isLast) + 1);
    const shown = rest.slice(0, BOTTLES_PAGE_LIMIT);
    if (rest.length <= BOTTLES_PAGE_LIMIT) return { rows: shown, next: null };
    const next = crypto.randomUUID();
    cursors.set(next, { read, last: structuredClone(shown[shown.length - 1]) });
    return { rows: shown, next };
  }

  function view({ actorId, canService = true }: FakeAccount, query: BottlesQuery): BottlesAnswer<BottlesRead<BottlesQuery["view"]>> {
    const { after, ...of } = query;
    const read = JSON.stringify([actorId, of]);
    const shown = ({ bottleId, wine, capacityMl, state, gone, place, slot, page: linked }: Bottle): OwnBottle =>
      ({ bottleId, wine, capacityMl, state, gone, canService, place, slot, page: linked });
    const answer = <T extends object>(first: T | null, found: { rows: unknown[]; next: string | null } | null) =>
      found ? give({ ...first, ...found } as unknown as BottlesRead<BottlesQuery["view"]>) : refuse("BOTTLES_REQUEST_INVALID");
    if (query.view === "bottle") {
      const bottle = ownBottle(actorId, query.id);
      if (!bottle) return refuse("BOTTLES_NOT_FOUND");
      return answer({ bottle: shown(bottle), sameWine: sameWine(bottle).length }, page(read, historyOf(bottle), ({ entryId }) => entryId, orderHistory, after));
    }
    const mine = [...bottles.values()].filter(({ owner }) => owner === actorId).sort(byId);
    if (query.view === "wine") {
      const { wineId, editionId } = query;
      const ofWine = mine.filter(({ gone, page: linked }) => !gone && linked?.wineId === wineId && (editionId === undefined || linked.editionId === editionId)).map(shown);
      const count = (status: OwnBottle["state"]["status"]) => ofWine.filter(({ state }) => state.status === status).length;
      const place = ({ state }: OwnBottle) => STATUSES.indexOf(state.status);
      return answer({ counts: { sealed: count("sealed"), open: count("open"), closed: count("closed") } },
        page(read, ofWine, ({ bottleId }) => bottleId, (rows) => rows.sort((one, other) => place(one) - place(other) || byId(one, other)), after));
    }
    if (query.view === "gone") return answer(null, page(read, mine.filter(({ gone }) => gone).map(shown), ({ bottleId }) => bottleId, (rows) => rows.sort(byId), after));
    type Row = BottlesRead<"records">["rows"][number];
    const records = mine.flatMap((bottle) => historyOf(bottle).map((entry): Row => ({ bottleId: bottle.bottleId, wine: bottle.wine, capacityMl: bottle.capacityMl, gone: bottle.gone, entry })));
    const order = (rows: Row[]) => [...Map.groupBy(rows.sort(byId), ({ bottleId }) => bottleId).values()].flatMap((own) =>
      orderHistory(own.map(({ entry }) => entry)).map((entry) => ({ ...own[0], entry })));
    return answer(null, page(read, records, ({ bottleId, entry }) => `${bottleId}/${entry.entryId}`, order, after));
  }

  function as(accountId: string | null): BottlesPort {
    /** Every call starts here: signed in, the request, the account that the page shows, and an account that is turned off. */
    function checked<T>(parsed: { success: true; data: T } | { success: false }, shown: (data: T) => string | null): BottlesAnswer<{ account: FakeAccount; data: T }> {
      const account = accounts.find((one) => one.accountId === accountId);
      if (!account) return refuse("SETUP_AUTH_REQUIRED");
      if (!parsed.success) return refuse("BOTTLES_REQUEST_INVALID");
      if (shown(parsed.data) !== accountId) return refuse(ACCOUNT_CHANGED);
      return account.turnedOff ? refuse("SETUP_ACTOR_DISABLED") : { ok: true, value: { account, data: parsed.data } };
    }
    return {
      async run(request) {
        const start = checked(bottleRequestSchema.safeParse(request), (data) => data.accountId);
        return start.ok ? run(start.value.account, start.value.data) : start;
      },
      async read<Q extends BottlesQuery>(query: Q) {
        const start = checked(bottlesQuerySchema.safeParse(query), () => accountId);
        return start.ok ? view(start.value.account, start.value.data) as BottlesAnswer<BottlesRead<Q["view"]>> : start;
      },
    };
  }

  return {
    as,
    add(owner, { wine, place, capacityMl = 750, count = 1, note = "Added by hand", page: linked = null }) {
      const added = { kind: "added", ...row(), count, place, note } as const;
      const typed = JSON.stringify([wine.producerName, wine.wineName, wine.vintageKind, wine.vintageYear, capacityMl]);
      const known = [...bottles.values()].find((one) => one.owner === owner && one.typed === typed);
      return Array.from({ length: count }, () => {
        const bottleId = crypto.randomUUID();
        bottles.set(bottleId, structuredClone({
          bottleId, owner, typed, wine: known?.wine ?? wine, capacityMl, place, slot: null, page: linked, gone: false, recorded: [added], claims: [],
          state: { status: "sealed", remainingMl: capacityMl, version: 0 },
        }));
        rename(owner, place);
        return bottleId;
      });
    },
    move(bottleId, to) {
      const bottle = stored(bottleId);
      if (bottle.state.status !== "sealed" || bottle.place.locationId === to.locationId) throw new Error("this bottle can't be moved there");
      bottle.state = { ...bottle.state, version: bottle.state.version + 1 };
      bottle.recorded = [...bottle.recorded, structuredClone({ kind: "move", ...row(), version: bottle.state.version, from: bottle.place, to } as const)];
      bottle.place = structuredClone(to);
      rename(bottle.owner, to);
      leave(bottle, "moved");
    },
    put(bottleId, slot) {
      const [bottle, time] = [stored(bottleId), at()];
      if (slot && bottle.state.status !== "sealed") throw new Error("only a sealed bottle can be in a slot");
      // A rack has one name, also for the slot this bottle leaves now. What was written down before keeps the one from then.
      for (const { owner, slot: other } of bottles.values()) if (slot && owner === bottle.owner && other?.unitId === slot.unitId) other.unitName = slot.unitName;
      leave(bottle, "owner", time);
      if (!slot) return;
      bottle.slot = structuredClone(slot);
      bottle.recorded = [...bottle.recorded, { kind: "placed", ...row(time), version: bottle.state.version, ...bottle.slot }];
    },
    retire(bottleId) {
      const bottle = stored(bottleId);
      leave(bottle, "retired");
      bottle.gone = true;
    },
    historyItems(actorId, bottleId, entryIds) {
      const bottle = ownBottle(actorId, bottleId);
      if (!bottle) return refuse("BOTTLES_NOT_FOUND");
      const items = historyOf(bottle).filter((entry) => entryIds.includes(entry.entryId) && (entry.kind !== "claim" || entry.takenBackAt === null));
      return items.length === new Set(entryIds).size ? give(items) : refuse("BOTTLES_ENTRY_CHANGED");
    },
  };
}
