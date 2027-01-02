// The legacy live helper: what an older live-database suite needs to run through
// `pnpm verify:phase` on the shared fixture instead of building its own clients.
// Test-only.
//
// A ported suite imports `createPilotFreshFixture` from ./pilot-fresh itself (live-suite
// admission wants the fixture entry imported directly by the suite) and passes it in:
//
//   const live = await openLegacyLive(createPilotFreshFixture);
//   live.insert("xwines_catalog", "wine_id", [{ wine_id: 1, name: "..." }]);
//   const { client, restaurantId } = await live.signIn("a1");
//   ...
//   await live.cleanup();
//
// - Synthetic rows go in through the owner session of ./pilot-fresh-sql (the cluster
//   and role guards in front of every statement, each statement behind a fresh check
//   of the runner's record), never through an API client. A suite passes values, not
//   SQL text (./legacy-live-sql).
// - signIn returns an ordinary signed-in client from the fixture and the scope it was
//   given: the actor's signup restaurant (the tenant older tables use) and the
//   businesses and venues of its active grants, read in the owner session. Before the
//   client is handed out, the helper reads the same three tables through it and
//   refuses unless it sees exactly that scope.
// - insert first reads the catalog: the key must be a primary key or a unique,
//   non-partial index of the table, and every foreign key into the table must point
//   at that key (./legacy-live-catalog). Otherwise it refuses before any write.
// - cleanup refuses, and deletes nothing, while a row outside this run points at a
//   tracked row (a row that a trigger wrote from it is this run's own); otherwise it
//   deletes every tracked row in one transaction (each delete behind the same check),
//   recounts the tracked keys and the referencing rows in a separate read and refuses
//   if one is left, and always runs the fixture's own cleanup, which must answer
//   `removed`.
// - The helper hands a suite no raw owner SQL: every statement it sends is built from
//   values by ./legacy-live-sql, so suite text can never end the read-only or write
//   transaction it runs in.
//
// The undo journal is not used: its entry kinds are closed, and an insert of a new
// synthetic row has nothing to restore. A run stopped before its cleanup leaves its
// rows; the next run of the same suite adopts exact whole-row twins of the rows it is
// about to insert and deletes them in its own cleanup, and a row that only shares a
// key makes the insert fail with nothing written (buildLegacyInsertSql).

import type { SupabaseClient } from "@supabase/supabase-js";

import type { PilotFreshActorName, PilotFreshFixture } from "./pilot-fresh";
import { loadFreshRuntimeEnv, ownerTargetFor, type GuardOptions, type VerifiedRuntime } from "./pilot-fresh-env";
import { assertNoLiveInjection } from "./pilot-fresh-guarded";
import { assertLegacyUniqueKey, buildLegacyReferencesSql, buildLegacyUniqueKeySql, parseLegacyReferences } from "./legacy-live-catalog";
import {
  assertNoLegacyLeftovers,
  assertNoLegacyReferences,
  buildLegacyDeleteSql,
  buildLegacyHeldCountSql,
  buildLegacyInsertSql,
  buildLegacyLeftoverSql,
  buildLegacyReferenceCountSql,
  legacyColumns,
  legacyTable,
  type LegacyRow,
  type LegacyTracked,
} from "./legacy-live-sql";
import { legacyScopeMismatch } from "./legacy-live-scope";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "./pilot-fresh-sql";

/** The agent's signup restaurant is stripped at provisioning, so it has no legacy tenant. */
export type LegacyActor = Exclude<PilotFreshActorName, "agent">;

export type LegacyScope = {
  actor: LegacyActor;
  /** The restaurant handle_new_user() gave this actor's signup; the actor owns it. */
  restaurantId: string;
  /** The businesses and venues of the actor's active grants, sorted. */
  businessIds: string[];
  venueIds: string[];
};

export type LegacySignedIn = LegacyScope & { client: SupabaseClient; accessToken: string };

export type LegacyLive = {
  fixture: PilotFreshFixture;
  /** Inserts synthetic rows in the owner session and tracks their keys for cleanup. */
  insert(table: string, key: string, rows: readonly LegacyRow[]): void;
  /** The actor's scope, read in the owner session. */
  scopeOf(actor: LegacyActor): LegacyScope;
  /** A signed-in client for the actor, after the helper checked what it sees. */
  signIn(actor: LegacyActor): Promise<LegacySignedIn>;
  /** Deletes and recounts the tracked rows, then runs the fixture's cleanup. */
  cleanup(): Promise<void>;
};

const sorted = (values: string[]) => [...values].sort();

async function ids(read: PromiseLike<{ data: unknown; error: { message: string } | null }>, what: string): Promise<string[]> {
  const { data, error } = await read;
  if (error || !Array.isArray(data)) throw new Error(`The signed-in client could not read ${what}: ${error?.message ?? "no rows"}.`);
  return sorted(data.map((row) => String((row as { id: unknown }).id)));
}

/**
 * Opens a helper session. The live environment is read and checked before the fixture
 * is created, so a run without the verified local target refuses before any write.
 * `guard` is for the plain tests only; a live run refuses it (assertNoLiveInjection).
 */
export async function openLegacyLive(
  create: () => Promise<PilotFreshFixture>,
  guard?: GuardOptions,
): Promise<LegacyLive> {
  assertNoLiveInjection(guard ? { guard } : {});
  const runtime: VerifiedRuntime = loadFreshRuntimeEnv(guard);
  const target = () => ownerTargetFor(runtime, guard);
  const fixture = await create();
  const record = fixture.record();
  const tracked: LegacyTracked[] = [];

  // Internal only: every read below is built by this module or ./legacy-live-sql.
  const query = (sql: string) => runOwnerQuery(target(), sql);

  function scopeOf(actor: LegacyActor): LegacyScope {
    const actorRow = sqlLiteral(record.ids.actorRowIds[actor]);
    const active = `FROM public.scope_grants g WHERE g.actor_id = ${actorRow} AND g.revoked_at IS NULL`;
    return {
      actor,
      restaurantId: record.signupRestaurantIds[actor],
      businessIds: query(`SELECT DISTINCT g.tenant_id ${active} AND g.tenant_kind = 'business' ORDER BY 1`),
      venueIds: query(`SELECT DISTINCT g.venue_id ${active} AND g.venue_id IS NOT NULL ORDER BY 1`),
    };
  }

  return {
    fixture,
    scopeOf,
    insert(table, key, rows) {
      legacyColumns(key, rows);
      const name = legacyTable(table);
      assertLegacyUniqueKey(query(buildLegacyUniqueKeySql(name, key)), name, key);
      const references = parseLegacyReferences(query(buildLegacyReferencesSql(name)), name, key);
      const [held] = query(buildLegacyHeldCountSql(table, key, rows));
      if (held !== "held|0") console.warn(`[legacy-live] ${table}: ${held}; only exact twins from an earlier run are adopted`);
      runOwnerSql(target(), buildLegacyInsertSql(table, key, rows));
      // Tracked only once the one transaction committed: a refused insert (a key held by
      // a row that is not a twin) must never make cleanup delete that row.
      tracked.push({ table, key, keys: rows.map((row) => row[key]), references });
    },
    async signIn(actor) {
      const scope = scopeOf(actor);
      const { client, accessToken } = await fixture.createJwtClient(actor);
      const seen = {
        restaurantIds: await ids(client.from("restaurants").select("id"), "restaurants"),
        businessIds: await ids(client.from("businesses").select("id"), "businesses"),
        venueIds: await ids(client.from("venues").select("id"), "venues"),
      };
      const granted = { restaurantIds: [scope.restaurantId], businessIds: scope.businessIds, venueIds: scope.venueIds };
      const mismatch = legacyScopeMismatch(actor, seen, granted);
      if (mismatch) throw new Error(mismatch);
      return { ...scope, client, accessToken };
    },
    async cleanup() {
      const problems: string[] = [];
      const done = tracked.splice(0);
      if (done.length > 0) {
        try {
          const counts = buildLegacyReferenceCountSql(done);
          assertNoLegacyReferences(counts ? query(counts) : [], done);
          runOwnerSql(target(), buildLegacyDeleteSql(done));
        } catch (error) {
          problems.push(`the delete was refused or failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        try {
          assertNoLegacyLeftovers(query(buildLegacyLeftoverSql(done)), done);
        } catch (error) {
          problems.push(error instanceof Error ? error.message : String(error));
        }
      }
      try {
        const outcome = await fixture.cleanup();
        if (outcome.kind !== "removed") problems.push(`the fixture kept rows: ${outcome.detail}`);
      } catch (error) {
        problems.push(`the fixture cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (problems.length > 0) throw new Error(`Legacy live cleanup failed: ${problems.join("; ")}`);
    },
  };
}
