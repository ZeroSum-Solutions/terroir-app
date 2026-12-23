import { custodyId, custodyScopeSchema, type CustodyScope } from "./contract";

/**
 * One tab at a time may take new stock work for a person at a venue. Whoever holds the turn looks at everything this
 * device keeps, saves its own request and starts sending it; the saved request then holds the others back, so the turn
 * is never kept while waiting for the server. A tab that closes gives its turn up by itself. Turns don't nest.
 *
 * "unsupported": this browser has no such lock. "busy": another tab kept the turn too long. Only "held" allows a write:
 * without the lock, Service can be read but nothing is recorded from it.
 */
export type StockTurn = { state: "held" | "busy" | "unsupported"; release: () => void };
export const STOCK_TURN_WAIT_MS = 5_000;
const none = () => {};
export const stockTurnName = (user: string, scope: CustodyScope) => {
  const at = custodyScopeSchema.parse(scope);
  return `terroir:stock-turn:v1:${custodyId.parse(user)}:${at.actorId}:${at.tenantId}:${at.venueId}`;
};

const lockManager = () => typeof navigator === "undefined" ? undefined : navigator.locks as LockManager | undefined;
export const stockTurnsSupported = () => !!lockManager();

export async function takeStockTurn(user: string, scope: CustodyScope, waitMs = STOCK_TURN_WAIT_MS): Promise<StockTurn> {
  const name = stockTurnName(user, scope), locks = lockManager();
  if (!locks) return { state: "unsupported", release: none };
  return new Promise(resolve => {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), waitMs);
    const busy = () => { clearTimeout(timer); resolve({ state: "busy", release: none }); };
    try { locks.request(name, { signal: stop.signal }, () => new Promise<void>(release => { clearTimeout(timer); resolve({ state: "held", release }); })).catch(busy); } catch { busy(); }
  });
}

const AGAIN_MS = 250;
/** Waits as long as it takes, for an answer that must not be lost or written out of turn. Null once `still` says it no longer matters. */
export async function waitForStockTurn(user: string, scope: CustodyScope, still: () => boolean, onWait: () => void): Promise<StockTurn | null> {
  while (still()) {
    const turn = await takeStockTurn(user, scope);
    if (turn.state !== "busy") { if (still()) return turn; turn.release(); return null; }
    if (still()) onWait();
    await new Promise(done => setTimeout(done, AGAIN_MS));
  }
  return null;
}
