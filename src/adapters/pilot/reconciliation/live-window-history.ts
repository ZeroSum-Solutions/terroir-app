import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { aggregateSessionCounts, type buildLotMeta } from "./live-window-assemble";
import { fetchEventsBetween } from "./live-window-read";
import { ReconciliationReadError, type PhysicalEventRow } from "./live-window-schemas";
import type { ExaminedSession } from "./live-window-select";
import type { CommittedSession } from "./live-window-sessions";

const BATCH = 20;
/** About ten nights of a 20-part count, or a year of weekly ones in four parts. */
const MAX_EXAMINED_SESSIONS = 200;

export type CountHistory = {
  /** Newest first. */
  examined: ExaminedSession[];
  events: PhysicalEventRow[];
  exhausted: boolean;
};

/**
 * Reads counts and the stock events between them, newest first, until `enough` is satisfied.
 * Starts with the newest pair, so an ordinary night costs one bounded read. An older stretch
 * too busy to read whole stops the walk; wines that needed it are then reported unavailable.
 */
export async function readCountHistory(
  client: ReceivingDb,
  scope: CustodyScope,
  /** Standing sessions, oldest first, ending with the closing one. */
  sessions: readonly CommittedSession[],
  lotMeta: ReturnType<typeof buildLotMeta>,
  enough: (history: CountHistory) => boolean,
): Promise<CountHistory> {
  const events = new Map<string, PhysicalEventRow>();
  const examined: ExaminedSession[] = [];
  let unread = sessions.length;
  const state = (): CountHistory => ({ examined, events: [...events.values()], exhausted: unread === 0 });

  const readBack = async (size: number) => {
    const from = Math.max(0, unread - size);
    const through = sessions[Math.min(unread, sessions.length - 1)];
    const rows = await fetchEventsBetween(client, scope, sessions[from].cutoff, through.cutoff);
    const byOperation = new Map<string, PhysicalEventRow[]>();
    for (const row of rows) {
      events.set(row.id, row);
      byOperation.set(row.operation_id, [...byOperation.get(row.operation_id) ?? [], row]);
    }
    for (let i = unread - 1; i >= from; i--) {
      const session = sessions[i];
      examined.push({ ...session, counts: aggregateSessionCounts(byOperation.get(session.operationId) ?? [], session.operationId, lotMeta) });
    }
    unread = from;
  };

  await readBack(2);
  let size = BATCH;
  while (unread > 0 && examined.length < MAX_EXAMINED_SESSIONS && !enough(state())) {
    try {
      await readBack(size);
    } catch (error) {
      if (!(error instanceof ReconciliationReadError) || error.code !== "reconciliation_limit_exceeded") throw error;
      if (size === 1) break;
      size = Math.ceil(size / 4);
    }
  }
  return state();
}
