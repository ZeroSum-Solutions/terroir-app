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
/** The load accounts that can still sign in: of this run, or of one that was stopped. */
export function openLoadAccounts(db: LoadDb): Account[] {
  return db.ownerQuery("SELECT u.id::text || ' ' || u.email FROM auth.users u WHERE u.email LIKE 'load-%@example.test' AND (u.banned_until IS NULL OR u.banned_until < now()) ORDER BY u.email")
    .map((line) => line.split(" ")).filter(([, email]) => LOAD_EMAIL.test(email ?? "")).map(([id, email]) => ({ id, email }));
}

export type Retained = { table: string; rows: number };
/** The rows of the load businesses these accounts own. */
export function retainedRows(db: LoadDb, accounts: readonly Account[]): Retained[] {
  if (accounts.length === 0) return [];
  const users = accounts.map(({ id }) => `${sqlLiteral(id)}::uuid`).join(", ");
  const businesses = `SELECT g.tenant_id FROM public.scope_grants g JOIN public.actors a ON a.id = g.actor_id WHERE a.auth_user_id IN (${users})`;
  return db.ownerQuery(WRITTEN_TABLES.map(([table, column]) => `SELECT '${table} ' || count(*) FROM public.${table} WHERE ${column} IN (${businesses})`).join("\nUNION ALL\n"))
    .map((line) => line.split(" ")).map(([table, rows]) => ({ table, rows: Number(rows) })).filter(({ rows }) => rows > 0);
}

export type Cleanup = { blocked: number; retained: Retained[] };
/** Blocks every open load account, then checks that none is left open. `block` is one checked Auth write batch. */
export async function cleanUp(db: LoadDb, block: (accounts: readonly Account[]) => Promise<void>): Promise<Cleanup> {
  const accounts = openLoadAccounts(db);
  if (accounts.length > 0) await block(accounts);
  const left = openLoadAccounts(db);
  if (left.length > 0) throw new Error(`${left.length} load sign-in(s) are still open`);
  return { blocked: accounts.length, retained: retainedRows(db, accounts) };
}

export function cleanupLine({ blocked, retained }: Cleanup): string {
  const rows = retained.reduce((sum, item) => sum + item.rows, 0);
  if (rows === 0) return `cleanup: ${blocked} sign-in(s) blocked, no business rows of theirs in the database`;
  return `cleanup: retained. ${blocked} sign-in(s) blocked; at least ${rows} rows stay in the local database, because stock history cannot be deleted by any role: ${retained.map((item) => `${item.table} ${item.rows}`).join(", ")}`;
}
