import type { CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "../receiving-catalog";
import { aggregateSessionCounts, type buildLotMeta } from "./live-window-assemble";
import { fetchObservationsBetween } from "./live-window-evidence";
import { fetchEventsBetween } from "./live-window-read";
import { MAX_ROWS_PER_STRETCH, MAX_ROWS_PER_TABLE } from "./live-window-read-pages";
import { ReconciliationReadError, type PhysicalEventRow, type PosObservationRow } from "./live-window-schemas";
import type { ExaminedSession } from "./live-window-select";
import type { CommittedSession } from "./live-window-sessions";

const BATCH = 20;
/** About ten nights of a 20-part count, or a year of weekly ones in four parts. */
const MAX_EXAMINED_SESSIONS = 200;

export type CountHistory = {
  /** Newest first. */
  examined: ExaminedSession[];
  events: PhysicalEventRow[];
  /** Sales, voids and refunds over the same dates. Empty without POS access. */
  observations: PosObservationRow[];
  exhausted: boolean;
};

/**
 * Reads counts with the stock events and sales between them, newest first, until `enough` is satisfied.
 * Starts with the newest pair, so an ordinary night costs one bounded read. An older stretch
 * too busy to read whole stops the walk; wines that needed it are then reported unavailable.
 */
export async function readCountHistory(
  client: ReceivingDb,
  scope: CustodyScope,
  /** Standing sessions, oldest first, ending with the closing one. */
  sessions: readonly CommittedSession[],
  lotMeta: ReturnType<typeof buildLotMeta>,
  includePos: boolean,
  enough: (history: CountHistory) => boolean,
): Promise<CountHistory> {
  const events = new Map<string, PhysicalEventRow>();
  const observations = new Map<string, PosObservationRow>();
  const examined: ExaminedSession[] = [];
  let unread = sessions.length;
  const state = (): CountHistory => ({
    examined, events: [...events.values()], observations: [...observations.values()], exhausted: unread === 0,
  });

  const readBack = async (size: number) => {
    const from = Math.max(0, unread - size);
    const through = sessions[Math.min(unread, sessions.length - 1)];
    // A stretch that cannot be made shorter by reading fewer counts may hold more.
    const most = size <= 2 ? MAX_ROWS_PER_STRETCH : MAX_ROWS_PER_TABLE;
    // Both ends are included, and a row read twice is kept once: rows of one count share one instant.
    const [rows, sales] = await Promise.all([
      fetchEventsBetween(client, scope, sessions[from].cutoff, through.cutoff, most),
      includePos ? fetchObservationsBetween(client, scope, sessions[from].cutoff, through.cutoff, most) : [],
    ]);
    for (const row of sales) observations.set(row.id, row);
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
