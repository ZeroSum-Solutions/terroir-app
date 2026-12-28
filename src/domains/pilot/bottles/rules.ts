import type { BottleState, HistoryEntry, OwnBottle, StockCommand, WasteReason } from "./port";

/** The rules of a bottle's history as plain functions. The database applies the same ones; screens and other lanes' fakes call these through `port.ts`. */

type Recorded = Exclude<HistoryEntry, { kind: "claim" | "year" }>;
type Said = Extract<HistoryEntry, { kind: "claim" }>;

/** Dates and times here have one fixed form, so they compare as text. */
const compare = (one: string | number, other: string | number) => (one < other ? -1 : one > other ? 1 : 0);
/** The first moment of a claim's date. An unknown date comes before all others. */
const startOf = (when: string | null) => (when === null ? "" : `${when}${"0000-01-01".slice(when.length)}T00:00:00.000000Z`);

/**
 * What Terroir recorded, in the order it happened. The receipt is where it starts. Stock events go by the bottle's version, never by
 * the clock. A slot event doesn't raise the version, so those of one version go by their time, which Storage keeps rising.
 */
function byVersion(one: Recorded, other: Recorded): number {
  const place = (entry: Recorded) => [
    entry.kind === "added" ? 0 : entry.version,
    // A slot event at a version came after the stock event that made that version.
    entry.kind === "placed" || entry.kind === "left" ? 1 : 0,
    entry.at,
    // From one slot to another is two rows with one time.
    entry.kind === "placed" ? 1 : 0,
    entry.entryId,
  ];
  const [left, right] = [place(one), place(other)];
  return left.reduce<number>((found, value, index) => found || compare(value, right[index]), 0);
}

/**
 * A bottle's history, oldest first. Give it the whole history: a part of it can come out in another order, so a page or a selection is
 * cut from the result. What was recorded keeps its own order. A claim stands where its date begins in UTC, so "2019"
 * comes before everything recorded in 2019, and before "2019-01". But it never stands later than the moment its owner first gave that
 * date: today can begin many hours before it does in UTC. Claims that begin at the same moment go by when they were written down, then
 * by id. If the server's clock went back, an entry counts as no earlier than the one before it. A corrected year has no version, because
 * it goes for several bottles, so it stands by its time.
 */
export function orderHistory(entries: readonly HistoryEntry[]): HistoryEntry[] {
  let latest = "";
  const recorded = entries.filter((entry): entry is Recorded => entry.kind !== "claim" && entry.kind !== "year").sort(byVersion).map((entry) => {
    if (entry.at > latest) latest = entry.at;
    return { entry, time: latest };
  });
  const said = entries.filter((entry): entry is Said => entry.kind === "claim")
    .sort((one, other) => compare(startOf(one.said.when), startOf(other.said.when)) || compare(one.said.when?.length ?? 0, other.said.when?.length ?? 0)
      || compare(one.at, other.at) || compare(one.entryId, other.entryId))
    .map((entry) => {
      const [begins, given] = [startOf(entry.said.when), [...entry.earlier, entry].find(({ said: { when } }) => when === entry.said.when)?.at ?? entry.at];
      return { entry, time: begins < given ? begins : given };
    });
  const years = entries.filter(({ kind }) => kind === "year").sort((one, other) => compare(one.at, other.at) || compare(one.entryId, other.entryId)).map((entry) => ({ entry, time: entry.at }));
  // The sort is stable, so entries with the same time keep the order they have here: claims first.
  return [...said, ...recorded, ...years].sort((one, other) => compare(one.time, other.time)).map(({ entry }) => entry);
}

/** Whether a claim's date hasn't begun anywhere yet. The earliest clocks are 14 hours ahead of UTC. */
export function claimIsAhead(when: string | null, now: Date): boolean {
  return when !== null && when > new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, when.length);
}

/** The bottle after a stock command, or null when the command doesn't fit it. The ledger decides again. Taking out and putting back change `gone`, which isn't part of the state. */
export function stateAfter({ state, capacityMl, gone }: Pick<OwnBottle, "state" | "capacityMl" | "gone">, command: StockCommand): BottleState | null {
  if (command.expectedVersion !== state.version || gone !== (command.kind === "put_back")) return null;
  const version = state.version + 1;
  if (command.kind === "take_out" || command.kind === "put_back") return state.status === "sealed" ? { ...state, version } : null;
  if (command.kind === "open") return state.status === "sealed" ? { ...state, status: "open", version } : null;
  if (state.status !== "open") return null;
  if (command.kind === "close") return state.remainingMl === 0 ? { ...state, status: "closed", version } : null;
  const remainingMl = state.remainingMl + (command.kind === "undo" ? command.amountMl : -command.amountMl);
  return command.remainingMl === state.remainingMl && remainingMl >= 0 && remainingMl <= capacityMl ? { ...state, remainingMl, version } : null;
}

/** The ledger takes no smaller bottle. */
const SMALLEST_ML = 50;
/** Whether a bottle can be in this state just after this command. A receipt has no capacity, so a full bottle only has to hold as much as the smallest one. */
export function isAfter(command: StockCommand, { status, remainingMl, version }: BottleState): boolean {
  if (version !== command.expectedVersion + 1) return false;
  if (command.kind === "take_out" || command.kind === "put_back") return status === "sealed" && remainingMl >= SMALLEST_ML;
  if (command.kind === "close") return status === "closed";
  if (status !== "open") return false;
  if (command.kind === "open") return remainingMl >= SMALLEST_ML;
  return remainingMl === command.remainingMl + (command.kind === "undo" ? command.amountMl : -command.amountMl);
}

/**
 * What finishing a bottle takes, or nothing for one that is finished or gone. The ledger closes only an empty open bottle, so the
 * rest is poured or thrown away first, and a bottle whose opening nobody recorded is opened first. A page keeps every command with its
 * own key before it sends the first, and sends the next one only after a receipt for the one before. If it stops halfway, the bottle is
 * truly in that state.
 */
export function finishCommands({ bottleId, state, gone }: Pick<OwnBottle, "bottleId" | "state" | "gone">, rest: { kind: "pour" } | { kind: "waste"; reason: WasteReason }): StockCommand[] {
  const { status, remainingMl, version } = state;
  if (status === "closed" || gone) return [];
  const steps = [
    ...(status === "sealed" ? [{ kind: "open", bottleId, preservation: "none" } as const] : []),
    // Only the command's own fields: a caller's option can carry more, and the opening would be saved before the rest is refused.
    ...(remainingMl > 0 ? [{ ...(rest.kind === "waste" ? { kind: rest.kind, reason: rest.reason } : { kind: rest.kind }), bottleId, remainingMl, amountMl: remainingMl }] : []),
    { kind: "close", bottleId } as const,
  ];
  return steps.map((step, index) => ({ ...step, expectedVersion: version + index }));
}

/**
 * The command that undoes this entry of this bottle's own history (an entry doesn't say whose it is), or null when it can't be undone: a pour or waste of a bottle that is open and not gone, or the
 * taking out of one that is still gone, when nothing came after it. A screen looks at `canService` before it offers a command of the ledger, so this doesn't, and
 * putting back doesn't need it. What wouldn't fit in the bottle can't be put back: somebody measured it since. A later `count`
 * forbids an undo that would fit too, but isn't seen here: the ledger then answers BOTTLES_UNDO_UNAVAILABLE. The command says that the same bottle is still here, so ask the person that first.
 */
export function undoCommand({ bottleId, state, capacityMl, gone }: Pick<OwnBottle, "bottleId" | "state" | "capacityMl" | "gone">, entry: HistoryEntry): StockCommand | null {
  if (entry.kind === "take_out") {
    return entry.undone || !gone || state.status !== "sealed" || entry.version !== state.version ? null : { kind: "put_back", bottleId, expectedVersion: state.version, undoesKey: entry.operationKey, sameBottleHere: true };
  }
  if ((entry.kind !== "pour" && entry.kind !== "waste") || entry.undone || gone || state.status !== "open") return null;
  const { amountMl, operationKey } = entry;
  if (state.remainingMl + amountMl > capacityMl) return null;
  return { kind: "undo", bottleId, expectedVersion: state.version, remainingMl: state.remainingMl, amountMl, undoesKey: operationKey, sameBottleHere: true };
}
