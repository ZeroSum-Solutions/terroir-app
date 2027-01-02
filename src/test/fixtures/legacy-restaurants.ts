// Two restaurants for an older live suite, and its `admin`. Test-only.
//
// These suites were written for a client with the server's key, which `pnpm verify:phase` hands to nobody. `legacyAdmin` answers the
// same calls in the owner session of ./pilot-fresh-sql, so that the checks in them can stay word for word. That session passes
// row-level security as the key did, and the tables' own rules hold for both. It knows the few calls below and nothing else: with
// another one the suite fails. A suite passes values, never SQL text (./legacy-live-sql).
//
// A suite imports the shared fixture itself and passes it in, as for ./legacy-live:
//
//   const two = await openTwoRestaurants(createPilotFreshFixture, ["Tenant A", "Tenant B"]);
//   ...
//   await two.close();
//
// A run that is killed before `close` leaves its rows, and the next one may fail on them: build the local stack again.
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { legacyIdentifier, legacyTable, legacyValue, type LegacyRow, type LegacySqlValue } from "./legacy-live-sql";
import type { PilotFreshFixture } from "./pilot-fresh";
import { loadFreshRuntimeEnv, ownerTargetFor, type VerifiedRuntime } from "./pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "./pilot-fresh-sql";

type Answer = { data: unknown; error: { code: string; message: string } | null };
/** The owner session: one reads, the other writes. The plain tests pass their own. */
export type OwnerSession = { query: (sql: string) => string[]; write: (sql: string) => void };

export const ownerSession = (runtime: VerifiedRuntime): OwnerSession =>
  ({ query: (sql) => runOwnerQuery(ownerTargetFor(runtime), sql), write: (sql) => runOwnerSql(ownerTargetFor(runtime), sql) });

const TAG = "$legacy_admin$", REFUSED = "LEGACY_ADMIN_REFUSED";
/** What the database refuses comes back as an error with its code, as the API gives it. What never got there is thrown. */
function tryWrite({ write }: OwnerSession, statement: string): Answer {
  if (statement.includes(TAG)) throw new Error("REFUSING: a value carries the helper's quote tag.");
  try {
    write(`DO ${TAG} BEGIN ${statement}; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION '${REFUSED} % %', SQLSTATE, SQLERRM; END ${TAG};`);
    return { data: null, error: null };
  } catch (error) {
    const refusal = new RegExp(`${REFUSED} (\\w{5}) ([^\\n]*)`).exec(error instanceof Error ? error.message : "");
    if (!refusal) throw error;
    return { data: null, error: { code: refusal[1], message: refusal[2] } };
  }
}

const list = (row: LegacyRow, one: (value: LegacySqlValue, column: string) => string) => Object.entries(row).map(([column, value]) => one(value, column)).join(", ");

/** A read or a delete. What it asks for is sent when it is awaited. */
class Asked implements PromiseLike<Answer> {
  private readonly where: string[] = [];
  private isOne = false;
  constructor(private readonly send: (where: string) => Answer) {}
  eq(column: string, value: LegacySqlValue): this {
    if (value === null) throw new Error("REFUSING: nothing equals null.");
    this.where.push(`${legacyIdentifier(column)} = ${legacyValue(value)}`);
    return this;
  }
  in(column: string, values: readonly LegacySqlValue[]): this {
    this.where.push(values.length > 0 ? `${legacyIdentifier(column)} IN (${values.map(legacyValue).join(", ")})` : "false");
    return this;
  }
  single(): this {
    this.isOne = true;
    return this;
  }
  private async answer(): Promise<Answer> {
    // Every call names its rows: without that it would be about all of them.
    if (this.where.length === 0) throw new Error("REFUSING: this names no rows.");
    const { data, error } = this.send(this.where.join(" AND "));
    if (error || !this.isOne) return { data, error };
    const rows = data as unknown[];
    return rows.length === 1 ? { data: rows[0], error } : { data: null, error: { code: "PGRST116", message: `${rows.length} rows, and not one` } };
  }
  then<Done = Answer, Failed = never>(done?: ((answer: Answer) => Done | PromiseLike<Done>) | null, failed?: ((reason: unknown) => Failed | PromiseLike<Failed>) | null): Promise<Done | Failed> {
    return this.answer().then(done, failed);
  }
}

/** The `admin` of an older suite. Typed as the client that it stands for, so that what the suite does with an answer stays as it is. */
export function legacyAdmin(owner: OwnerSession): SupabaseClient {
  return {
    from(name: string) {
      const table = legacyTable(name);
      return {
        select: (columns: string, ...options: unknown[]) => new Asked((where) => {
          if (options.length > 0) throw new Error("REFUSING: a read takes no options here.");
          const [rows] = owner.query(`SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]') FROM (SELECT ${columns.split(",").map((column) => legacyIdentifier(column.trim())).join(", ")} FROM ${table} WHERE ${where}) r`);
          return { data: JSON.parse(rows), error: null };
        }),
        insert: async (row: LegacyRow) => tryWrite(owner, `INSERT INTO ${table} (${list(row, (_, column) => legacyIdentifier(column))}) VALUES (${list(row, legacyValue)})`),
        delete: () => new Asked((where) => tryWrite(owner, `DELETE FROM ${table} WHERE ${where}`)),
      };
    },
    /** A function that only answers, with one value. */
    async rpc(name: string, values: LegacyRow) {
      const answers = owner.query(`SELECT coalesce(to_jsonb(${legacyTable(name)}(${list(values, (value, column) => `${legacyIdentifier(column)} => ${legacyValue(value)}`)})), 'null')`);
      if (answers.length !== 1) throw new Error(`REFUSING: ${name} answers with ${answers.length} rows.`);
      return { data: JSON.parse(answers[0]), error: null };
    },
  } as unknown as SupabaseClient;
}

export type TwoRestaurants = {
  admin: SupabaseClient;
  restaurantA: string;
  restaurantB: string;
  /** Each is signed in as somebody on the staff of that restaurant, and of no other. What came with their account is theirs alone. */
  userAClient: SupabaseClient;
  userBClient: SupabaseClient;
  /** Deletes the two restaurants with all that is theirs, the records of wines that this run made, and the fixture's own. */
  close(): Promise<void>;
};

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function openTwoRestaurants(create: () => Promise<PilotFreshFixture>, names: readonly [string, string]): Promise<TwoRestaurants> {
  const owner = ownerSession(loadFreshRuntimeEnv()), [since] = owner.query("SELECT clock_timestamp()"), fixture = await create();
  const restaurantA = randomUUID(), restaurantB = randomUUID();
  const close = async () => {
    const problems: string[] = [];
    for (const step of [
      // A wine's record belongs to no restaurant, so none goes with one. Any that was there before, or that another restaurant has too,
      // stays. One that no restaurant has goes as well: a check that failed may have let it in.
      () => owner.write(`DELETE FROM public.restaurants WHERE id IN (${sqlLiteral(restaurantA)}, ${sqlLiteral(restaurantB)});
DELETE FROM public.canonical_wines c WHERE c.created_at >= ${sqlLiteral(since)} AND NOT EXISTS (SELECT 1 FROM public.wine_variants v WHERE v.canonical_wine_id = c.id);`),
      async () => {
        if ((await fixture.cleanup()).kind !== "removed") throw new Error("the shared fixture kept rows of this run");
      },
    ]) {
      try {
        await step();
      } catch (error) {
        problems.push(said(error));
      }
    }
    if (problems.length > 0) throw new Error(`The two restaurants weren't taken away: ${problems.join("; ")}`);
  };
  try {
    owner.write(`INSERT INTO public.restaurants(id, name) VALUES (${sqlLiteral(restaurantA)}, ${sqlLiteral(names[0])}), (${sqlLiteral(restaurantB)}, ${sqlLiteral(names[1])});
INSERT INTO public.memberships(user_id, restaurant_id, role) VALUES (${sqlLiteral(fixture.actors.a1.id)}, ${sqlLiteral(restaurantA)}, 'staff'), (${sqlLiteral(fixture.actors.b1.id)}, ${sqlLiteral(restaurantB)}, 'staff');`);
    const { client: userAClient } = await fixture.createJwtClient("a1"), { client: userBClient } = await fixture.createJwtClient("b1");
    return { admin: legacyAdmin(owner), restaurantA, restaurantB, userAClient, userBClient, close };
  } catch (error) {
    await close().catch((left: unknown) => { throw new Error(`${said(error)} ${said(left)}`, { cause: error }); });
    throw error;
  }
}
