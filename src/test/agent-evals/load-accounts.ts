import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import type { TenantName } from "./load-plan";
import type { LoadDb } from "./load-seed";

/**
 * The end of a load. Stock history cannot be deleted by any role: the database
 * refuses it, and going round that would break the rule the product rests on.
 * So the two sign-ins are blocked and the rows that stay are counted by table.
 */
export const loadEmail = (run: string, tenant: TenantName) => `load-${run}-${tenant}@example.test`;
const LOAD_EMAIL = /^load-[0-9a-f]{12}-(?:large|small)@example\.test$/;

/** The tables the load writes that name their business, with the column that does. The sign-ins, their default restaurant, the shared catalog and rows with no business column stay too, uncounted. */
export const WRITTEN_TABLES: readonly (readonly [table: string, column: string])[] = [
  ["tenants", "id"], ["venues", "business_id"], ["scope_grants", "tenant_id"], ["custody_locations", "tenant_id"], ["pilot_catalog_approvals", "business_id"],
  ...["stock_operations", "receipts", "receipt_lines", "receipt_line_dispositions", "receipt_money_components", "stock_lots", "stock_accounts",
    "stock_balances", "stock_movements", "stock_postings", "physical_bottles", "physical_stock_events", "pilot_pos_observations", "pilot_pos_links",
  ].map((table) => [table, "owner_tenant_id"] as const),
];

export type Account = { id: string; email: string };
const accounts = (db: LoadDb, more = ""): Account[] =>
  db.ownerQuery(`SELECT u.id::text || ' ' || u.email FROM auth.users u WHERE u.email LIKE 'load-%@example.test'${more} ORDER BY u.email`)
    .map((line) => line.split(" ")).filter(([, email]) => LOAD_EMAIL.test(email ?? "")).map(([id, email]) => ({ id, email }));
/** The load accounts that can still sign in: of this run, or of one that was stopped. */
export const openLoadAccounts = (db: LoadDb): Account[] => accounts(db, " AND (u.banned_until IS NULL OR u.banned_until < now())");
/** Every load account ever made here, blocked or not. */
export const allLoadAccounts = (db: LoadDb): Account[] => accounts(db);

/**
 * Limits are taken only from a database no load ran in before. Rows of an
 * earlier load stay and slow every read, so limits taken over them would let a
 * later, slower version pass.
 */
export function assertFirstLoad(db: LoadDb): void {
  const earlier = allLoadAccounts(db).length;
  if (earlier > 0) throw new Error(`limits are recorded only in a fresh local database: ${earlier} load account(s) of earlier runs are here, and their rows stay. Run without --record, or start from a fresh local database.`);
}

export type Retained = { table: string; rows: number };
/** The rows of the load businesses these accounts own. */
export function retainedRows(db: LoadDb, owners: readonly Account[]): Retained[] {
  if (owners.length === 0) return [];
  const users = owners.map(({ id }) => `${sqlLiteral(id)}::uuid`).join(", ");
  const businesses = `SELECT g.tenant_id FROM public.scope_grants g JOIN public.actors a ON a.id = g.actor_id WHERE a.auth_user_id IN (${users})`;
  return db.ownerQuery(WRITTEN_TABLES.map(([table, column]) => `SELECT '${table} ' || count(*) FROM public.${table} WHERE ${column} IN (${businesses})`).join("\nUNION ALL\n"))
    .map((line) => line.split(" ")).map(([table, rows]) => ({ table, rows: Number(rows) })).filter(({ rows }) => rows > 0);
}

export type Cleanup = { blocked: number; retained: Retained[] };
/** Blocks every open load account, checks that none is left open, then counts the rows of every load so far. `block` is one checked Auth write batch. */
export async function cleanUp(db: LoadDb, block: (accounts: readonly Account[]) => Promise<void>): Promise<Cleanup> {
  const open = openLoadAccounts(db);
  if (open.length > 0) await block(open);
  const left = openLoadAccounts(db);
  if (left.length > 0) throw new Error(`${left.length} load sign-in(s) are still open`);
  return { blocked: open.length, retained: retainedRows(db, allLoadAccounts(db)) };
}

export function cleanupLine({ blocked, retained }: Cleanup): string {
  const rows = retained.reduce((sum, item) => sum + item.rows, 0);
  if (rows === 0) return `cleanup: ${blocked} sign-in(s) blocked, no business rows of any load in the database`;
  return `cleanup: retained. ${blocked} sign-in(s) blocked; at least ${rows} rows of this and earlier loads stay in the local database, because stock history cannot be deleted by any role: ${retained.map((item) => `${item.table} ${item.rows}`).join(", ")}`;
}
