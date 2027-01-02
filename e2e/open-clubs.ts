import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, startOwnerHold } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./two-people";

const owner = () => ownerTargetFor(loadFreshRuntimeEnv());
const KINDS = ["club", "club_event", "event_note", "wine_page"].map((kind) => `'${kind}'`).join(", ");

/**
 * `test` with clubs, their tastings, the notes about those and wine pages switched on, which nobody can do in the app
 * (docs/runbooks/rebuild-release.md). Each switch goes back to what it was. Only the Clubs lane's spec may use it.
 */
export const test = base.extend<{ openClubs: void }>({
  openClubs: [async ({}, provide) => {
    const before = runOwnerQuery(owner(), `select kind || ' ' || is_on::text from public.surface_switches where kind in (${KINDS}) order by kind`);
    const wasOn = before.map((row) => row.split(" ")).filter(([, isOn]) => isOn === "true").map(([kind]) => `'${kind}'`);
    if (before.length !== 4) throw new Error("The switches for clubs are not in this database.");
    try {
      runOwnerSql(owner(), `update public.surface_switches set is_on = true where kind in (${KINDS});`);
      await provide();
    } finally {
      runOwnerSql(owner(), `update public.surface_switches set is_on = kind in (${["''", ...wasOn].join(", ")}) where kind in (${KINDS});`);
    }
  }, { auto: true }],
});

/** Less than the 8 seconds after which the database gives up on a member's command. */
const HOLD_SECONDS = 6;
/** Sessions that wait for what the hold with this tag has, directly or behind another that waits for it; -1 while it has nothing yet. */
const waitersOn = (tag: string) => Number(runOwnerQuery(owner(), `with recursive queue(pid) as (
  select pid from pg_stat_activity where wait_event = 'PgSleep' and pid <> pg_backend_pid() and query like '%/* ${tag} */%'
  union select w.pid from queue q join pg_stat_activity w on q.pid = any(pg_blocking_pids(w.pid))) select count(*) - 1 from queue`)[0]);

/**
 * Lets commands about one tasting meet in the database, however long each is on its way. `send` sends them while its row is held, and
 * the hold ends after all of them wait there. Without the lock that takes them one by one, each would have counted the seats before the
 * other was stored. It changes nothing.
 */
export async function meetAt(eventId: string, commands: number, send: () => Promise<void>): Promise<void> {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(eventId)) throw new Error("That is no tasting.");
  const tag = `hold_${eventId.replaceAll("-", "_")}`, state = { isOver: false };
  const held = startOwnerHold(owner(), `select 1 from public.club_events where event_id = '${eventId}' for update;\nselect pg_sleep(${HOLD_SECONDS}) /* ${tag} */;`)
    .finally(() => { state.isOver = true; });
  const until = async (waiters: number) => {
    while (waitersOn(tag) < waiters) {
      if (state.isOver) throw new Error(`The hold ended before ${waiters} commands waited for it.`);
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  };
  await Promise.all([held, (async () => { await until(0); await send(); await until(commands); })()]);
}
