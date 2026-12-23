import { custodyId, custodyScopeSchema, type CustodyScope } from "./contract";

/**
 * One tab at a time may take new stock work for a person at a venue. Whoever holds the turn looks at everything this
 * device keeps, saves its own request and starts sending it; the saved request then holds the others back, so the turn
 * is never kept while waiting for the server. A tab that closes gives its turn up by itself. Turns don't nest.
 *
 * "busy": another tab kept the turn too long. "unsupported": this browser has no such lock, or won't give one here.
 */
export type StockTurn = { state: "held" | "busy" | "unsupported"; release: () => void };
export const STOCK_TURN_WAIT_MS = 5_000;
const none = () => {};
export const stockTurnName = (user: string, scope: CustodyScope) => {
  const at = custodyScopeSchema.parse(scope);
  return `terroir:stock-turn:v1:${custodyId.parse(user)}:${at.actorId}:${at.tenantId}:${at.venueId}`;
};

export async function takeStockTurn(user: string, scope: CustodyScope, waitMs = STOCK_TURN_WAIT_MS): Promise<StockTurn> {
  const name = stockTurnName(user, scope), locks = typeof navigator === "undefined" ? undefined : navigator.locks as LockManager | undefined;
  if (!locks) return { state: "unsupported", release: none };
  return new Promise(resolve => {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), waitMs);
    const failed = (error?: unknown) => {
      clearTimeout(timer);
      resolve({ state: stop.signal.aborted || error instanceof Error && error.name === "AbortError" ? "busy" : "unsupported", release: none });
    };
    try { locks.request(name, { signal: stop.signal }, () => new Promise<void>(release => { clearTimeout(timer); resolve({ state: "held", release }); })).catch(failed); } catch (error) { failed(error); }
  });
}

/**
 * Says that one saved request is on its way, from its send until its answer is saved. It never waits, so it may be
 * taken inside a turn. "busy": another tab, or an earlier visit in this one, is sending the same request right now.
 */
export async function takeFlight(name: string): Promise<StockTurn> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks as LockManager | undefined;
  if (!locks) return { state: "unsupported", release: none };
  return new Promise(resolve => {
    const failed = () => resolve({ state: "unsupported", release: none });
    try {
      locks.request(name, { ifAvailable: true }, lock => lock ? new Promise<void>(release => resolve({ state: "held", release })) : resolve({ state: "busy", release: none })).catch(failed);
    } catch { failed(); }
  });
}

/** A saved answer is worth waiting for a little longer than a new request, in short tries. */
const TRIES = 3, TRY_MS = 2_000;
/**
 * For saving an answer or clearing an entry: `task` never runs while another tab has the turn. `held` false means
 * nothing was touched, so the entry stays and can be tried again. Not for use while holding a turn.
 */
export async function inStockTurn<T>(user: string, scope: CustodyScope, task: () => T): Promise<{ held: true; value: T } | { held: false }> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const turn = await takeStockTurn(user, scope, TRY_MS);
    if (turn.state === "busy") continue;
    try { return { held: true, value: task() }; } finally { turn.release(); }
  }
  return { held: false };
}
