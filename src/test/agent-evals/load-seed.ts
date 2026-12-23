import { custodyId } from "@/domains/custody/contract";
import { sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import {
  batches, leaveOpen, matchItems, materializeItems, plannedTotals, receiptItems, saleItems, serviceGroups,
  type Listed, type Scope, type SeedItem, type SeededBottle, type TenantName, type TenantSize, type Totals,
} from "./load-plan";

/**
 * Seeds one business through the product's own database functions, as its
 * signed-in owner: the functions check the grant, the state and the history
 * exactly as they do for a request. Only the transport differs. A guarded HTTP
 * write re-checks the containers each time, which is too slow for the tens of
 * thousands of writes here, so batches go through the verified owner session.
 */
export type LoadDb = { owner: (sql: string) => void; ownerQuery: (sql: string) => string[] };
export const WRITES = {
  receipt: "pilot_commit_receipt", materialize: "pilot_materialize_bottles",
  service: "pilot_commit_physical_service", pos: "pilot_commit_pos",
} as const;

const uuid = (value: string) => `${sqlLiteral(custodyId.parse(value))}::uuid`;

/** One transaction body: the batch's writes, in order, with the person's identity and the `authenticated` role until it commits. */
export function asPersonSql(userId: string, write: keyof typeof WRITES, scope: Scope, items: readonly SeedItem[]): string {
  const claims = JSON.stringify({ sub: custodyId.parse(userId), role: "authenticated" });
  const data = JSON.stringify(items);
  if (items.length === 0 || data.includes("$load$")) throw new Error("a load batch is empty or cannot be quoted");
  return [
    `SELECT set_config('request.jwt.claims', ${sqlLiteral(claims)}, true);`,
    "SET LOCAL ROLE authenticated;",
    "DO $load$",
    "DECLARE item record;",
    "BEGIN",
    `  FOR item IN SELECT value->>'key' AS key, value->'command' AS command FROM jsonb_array_elements(${sqlLiteral(data)}::jsonb) WITH ORDINALITY AS listed(value, ordinal) ORDER BY ordinal LOOP`,
    `    PERFORM public.${WRITES[write]}(${uuid(scope.tenantId)}, ${uuid(scope.venueId)}, item.key::uuid, item.command);`,
    "  END LOOP;",
    "END",
    "$load$;",
  ].join("\n");
}

/** Small enough that a page of rows stays well under the 1 MB the owner session returns. */
const PAGE = 2_000;
/** Reads every row by id, a page at a time. `select` gives a JSON object with an `id`; `idColumn` is what it is ordered by. */
export function readRows<T extends { id: string }>(db: LoadDb, select: string, from: string, where: string, idColumn: string): T[] {
  const rows: T[] = [];
  for (;;) {
    const after = rows.at(-1);
    const page = db.ownerQuery(`SELECT ${select}::text FROM ${from} WHERE ${where}${after ? ` AND ${idColumn} > ${uuid(after.id)}` : ""} ORDER BY ${idColumn} LIMIT ${PAGE}`);
    if (page.length === 0) return rows;
    rows.push(...page.map((line) => JSON.parse(line) as T));
  }
}

const owned = (scope: Scope, alias: string) => `${alias}.owner_tenant_id = ${uuid(scope.tenantId)}`;
/** The lots whose bottles are tracked one by one, known by the size of their delivery line. */
function readTrackedLots(db: LoadDb, scope: Scope, { tracked }: TenantSize): string[] {
  const lots = readRows<{ id: string }>(db, "json_build_object('id', l.id)",
    "public.stock_lots l JOIN public.receipt_line_dispositions d ON d.id = l.origin_disposition_id JOIN public.receipt_lines r ON r.id = d.receipt_line_id",
    `${owned(scope, "l")} AND r.received_packages = ${Math.trunc(tracked.packages)}`, "l.id");
  if (lots.length !== tracked.receipts) throw new Error(`the load planned ${tracked.receipts} tracked deliveries and the database holds ${lots.length}`);
  return lots.map((lot) => lot.id);
}
/** Giving a lot its bottles writes a row for each one, so a batch is held to about this many bottles. */
const BOTTLES_PER_BATCH = 1_000;

type BottleRow = { id: string; lot: string; wine: string; package: string; capacity: number; remaining: number; version: number; status: "sealed" | "open" | "closed" };
export const readBottles = (db: LoadDb, scope: Scope): SeededBottle[] => readRows<BottleRow>(db,
  "json_build_object('id', b.id, 'lot', b.lot_id, 'wine', b.wine_id, 'package', l.package_id, 'capacity', b.captured_capacity_ml, 'remaining', b.remaining_ml, 'version', b.state_version, 'status', b.status)",
  "public.physical_bottles b JOIN public.stock_lots l ON l.id = b.lot_id", owned(scope, "b"), "b.id").map((row) => ({
  tenantId: scope.tenantId, venueId: scope.venueId, bottleId: row.id, lotId: row.lot, wineId: row.wine, packageId: row.package,
  capturedCapacityMl: row.capacity, remainingMl: row.remaining, stateVersion: row.version, status: row.status,
}));

/** The pour of each bottle and the sale entered for it, by the till number the plan gave it. */
function readMatches(db: LoadDb, scope: Scope, run: string, tenant: TenantName, size: TenantSize, bottles: readonly SeededBottle[]) {
  const pours = new Map(readRows<{ id: string; bottle: string }>(db, "json_build_object('id', e.id, 'bottle', e.bottle_id)",
    "public.physical_stock_events e", `${owned(scope, "e")} AND e.event_kind = 'pour'`, "e.id").map((row) => [row.bottle, row.id]));
  const sales = new Map(readRows<{ id: string; till: string }>(db, "json_build_object('id', o.id, 'till', o.source_event_id)",
    "public.pilot_pos_observations o", owned(scope, "o"), "o.id").map((row) => [row.till, row.id]));
  return saleItems(run, tenant, size, bottles, new Date(0)).slice(0, size.matched).map(({ command }, n) => {
    const observationId = sales.get(String(command.sourceEventId)), physicalEventId = pours.get(bottles[n].bottleId);
    if (!observationId || !physicalEventId) throw new Error(`load sale ${n + 1} or its pour was not saved`);
    return { observationId, physicalEventId };
  });
}

export function countsSql(scope: Scope): string {
  const of = (table: string, more = "") => `(SELECT count(*) FROM public.${table} t WHERE ${owned(scope, "t")}${more})`;
  return `SELECT json_build_object('receiptLines', ${of("receipt_lines")}, `
    + `'packages', (SELECT COALESCE(sum(t.received_packages), 0) FROM public.receipt_lines t WHERE ${owned(scope, "t")}), 'bottles', ${of("physical_bottles")}, `
    + `'finishedBottles', ${of("physical_bottles", " AND t.status = 'closed'")}, 'events', ${of("physical_stock_events")}, `
    + `'sales', ${of("pilot_pos_observations")}, 'matches', ${of("pilot_pos_links")})::text`;
}

export type SeedInput = {
  db: LoadDb; run: string; tenant: TenantName; size: TenantSize; userId: string; scope: Scope; listed: readonly Listed[];
  now?: () => Date; log?: (line: string) => void;
};
/** Writes the plan and returns what the database then holds. Throws unless that is exactly the plan. */
export function seedTenant({ db, run, tenant, size, userId, scope, listed, now = () => new Date(), log = () => undefined }: SeedInput): Totals {
  const send = (what: string, write: keyof typeof WRITES, groups: readonly SeedItem[][]) => {
    const started = performance.now();
    for (const group of groups) if (group.length > 0) db.owner(asPersonSql(userId, write, scope, group));
    log(`${tenant}: ${groups.reduce((sum, group) => sum + group.length, 0)} ${what} in ${Math.round((performance.now() - started) / 1000)} s`);
  };
  send("receipts", "receipt", batches(receiptItems(run, tenant, size, listed), 250));
  send("lots given bottles", "materialize", batches(materializeItems(run, tenant, readTrackedLots(db, scope, size)), Math.max(1, Math.floor(BOTTLES_PER_BATCH / size.tracked.packages))));
  const bottles = leaveOpen(size, readBottles(db, scope), listed[0].packageId);
  send("bottle events", "service", batches(serviceGroups(run, tenant, size, scope, bottles), 150).map((group) => group.flat()));
  send("sales", "pos", batches(saleItems(run, tenant, size, bottles, now()), 500));
  send("matched sales", "pos", batches(matchItems(run, tenant, readMatches(db, scope, run, tenant, size, bottles)), 500));
  const held = JSON.parse(db.ownerQuery(countsSql(scope))[0] ?? "null") as Totals | null;
  const planned = plannedTotals(size);
  const wrong = (Object.keys(planned) as (keyof Totals)[]).filter((key) => held?.[key] !== planned[key]);
  if (!held || wrong.length > 0) throw new Error(`the ${tenant} load business is not what was planned: ${wrong.map((key) => `${key} ${held?.[key] ?? "unread"}, planned ${planned[key]}`).join("; ")}`);
  return held;
}

/** Every record id of one business that an answer could carry. */
export function readTenantIds(db: LoadDb, scope: Scope): string[] {
  const ids = (table: string) => readRows<{ id: string }>(db, "json_build_object('id', t.id)", `public.${table} t`, owned(scope, "t"), "t.id").map((row) => row.id);
  return [scope.tenantId, scope.venueId, scope.actorId, ...["receipts", "stock_lots", "physical_bottles", "physical_stock_events", "pilot_pos_observations", "pilot_pos_links"].flatMap(ids)];
}

