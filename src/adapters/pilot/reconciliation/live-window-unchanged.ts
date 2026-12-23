import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { readsStoodStill } from "./live-window-complete-read";
import { fetchCommittedSessions } from "./live-window-read";
import { refuseRead } from "./live-window-read-pages";
import type { WineWindow } from "./live-window-select";
import { resolveCommittedSessions, type CommittedSession } from "./live-window-sessions";
import { readUndoneCounts, type UndoneCounts } from "./live-window-undone";

/** Every count a wine is compared by. */
export const countsUsed = (wine: WineWindow) =>
  [...wine.closing.sessions, ...wine.opening?.sessions ?? [], ...wine.emptyAt ? [wine.emptyAt] : []];

/**
 * Refuses the read when a count that a wine is compared by was undone since the undone counts were
 * read, or when newer counts pushed it off a full list, which then no longer says that it stands.
 */
async function assertCountsStand(
  client: ReceivingDb, scope: CustodyScope, before: UndoneCounts, wines: readonly WineWindow[],
): Promise<void> {
  const now = await readUndoneCounts(client, scope);
  const inDoubt = (id: string) => (now.excluded.has(id) && !before.excluded.has(id))
    || (!now.complete && before.standing.has(id) && !now.standing.has(id));
  if (wines.some((wine) => countsUsed(wine).some(({ sessionId }) => inDoubt(sessionId)))) throw refuseRead("changed");
}

/** Refuses the read when a count was saved since: its counts would be in the stock but not in the report. */
async function assertSameCounts(client: ReceivingDb, scope: CustodyScope, before: readonly CommittedSession[]): Promise<void> {
  const { sessions, reconciliations } = await fetchCommittedSessions(client, scope);
  const known = (list: readonly CommittedSession[]) => list.map((s) => `${s.sessionId} ${s.operationId}`).sort().join();
  if (known(resolveCommittedSessions(sessions, reconciliations)) !== known(before)) throw refuseRead("changed");
}

/** The one check that everything read shows the same moment. Asked last: nothing may be read after it. */
export async function assertNothingChanged(
  client: ReceivingDb, scope: CustodyScope,
  read: { committed: readonly CommittedSession[]; undone: UndoneCounts; wines: readonly WineWindow[] },
): Promise<void> {
  const [still] = await Promise.all([
    readsStoodStill(client),
    assertSameCounts(client, scope, read.committed),
    assertCountsStand(client, scope, read.undone, read.wines),
  ]);
  if (!still) throw refuseRead("changed");
}
