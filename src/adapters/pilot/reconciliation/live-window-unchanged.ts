import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { countRows } from "./live-window-complete-read";
import { countObservationsBetween } from "./live-window-evidence";
import type { CountHistory } from "./live-window-history";
import { countEventsBetween } from "./live-window-read";
import { refuseRead } from "./live-window-read-pages";
import type { WineWindow } from "./live-window-select";
import { readUndoneCounts, type UndoneCounts } from "./live-window-undone";

/** Every count a wine is compared by. */
export const countsUsed = (wine: WineWindow) =>
  [...wine.closing.sessions, ...wine.opening?.sessions ?? [], ...wine.emptyAt ? [wine.emptyAt] : []];

/**
 * Asked last, after everything else was read. A count begun before the closing one can be saved
 * during the read, and sales can be imported for dates already read. The stock and evidence read
 * after that would then not fit the records read before it. Rows of these dates are only ever
 * added, so the same number of them proves that none was. Later dates may change: they were
 * read together with the stock.
 */
export async function assertSameHistory(
  client: ReceivingDb, scope: CustodyScope, history: CountHistory, through: string,
): Promise<void> {
  const from = history.examined.at(-1)!.cutoff;
  const [events, observations] = await Promise.all([
    countRows(countEventsBetween(client, scope, from, through)),
    countRows(countObservationsBetween(client, scope, from, through)),
  ]);
  if (events !== history.events.length || observations !== history.observations.length) throw refuseRead("changed");
}

/**
 * Refuses the read when a count that a wine is compared by was undone since the undone counts were
 * read, or when newer counts pushed it off a full list, which then no longer says that it stands.
 */
export async function assertCountsStand(
  client: ReceivingDb, scope: CustodyScope, before: UndoneCounts, wines: readonly WineWindow[],
): Promise<void> {
  const now = await readUndoneCounts(client, scope);
  const inDoubt = (id: string) => (now.excluded.has(id) && !before.excluded.has(id))
    || (!now.complete && before.standing.has(id) && !now.standing.has(id));
  if (wines.some((wine) => countsUsed(wine).some(({ sessionId }) => inDoubt(sessionId)))) throw refuseRead("changed");
}
