import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { adviceCandidateSchema, adviceId, evidenceSchema, wineFactsSchema, type AdviceCandidate, type AdviceScope } from "@/domains/pilot/advice/contract";
const identitySchema = z.object({ package_id: adviceId, producer_name: z.string().max(1000), wine_name: z.string().max(1000), vintage_kind: z.enum(["unknown", "non_vintage", "year"]), vintage_year: z.number().int().nullable(), volume_ml: z.number().int().min(50).max(30000) });
type Filter = readonly [column: string, value: string];
async function pages(client: ReceivingDb, table: string, columns: string, key: string, scope: AdviceScope, options: { secondaryKey?: string; filters?: readonly Filter[]; /** A column that must be above zero. */ above0?: string } = {}): Promise<unknown[]> {
  const { secondaryKey, filters = [], above0 } = options;
  const rows: unknown[] = []; let cursor: string | undefined; let secondaryCursor: string | undefined;
  for (;;) { let q = client.from(table).select(columns).eq("owner_tenant_id", scope.tenantId);
    q = scope.venueId === null ? q.is("venue_id", null) : q.eq("venue_id", scope.venueId);
    for (const [column, value] of filters) q = q.eq(column, value);
    if (above0) q = q.gt(above0, 0);
    q = q.order(key); if(secondaryKey)q=q.order(secondaryKey); q=q.range(0,999); if(cursor)q=secondaryKey?q.or(`${key}.gt.${cursor},and(${key}.eq.${cursor},${secondaryKey}.gt.${secondaryCursor})`):q.gt(key,cursor);
    const { data, error } = await q;
    if (error || !Array.isArray(data) || rows.length + data.length > 10000) throw new Error("advice_read_unavailable");
    rows.push(...data); if (data.length === 0) return rows; // a short page is not an end marker under a hosted row cap
    const last=z.record(z.string(),z.unknown()).parse(data[data.length-1]); const next=adviceId.parse(last[key]);const nextSecondary=secondaryKey?adviceId.parse(last[secondaryKey]):undefined;
    if(cursor&&(next<cursor||next===cursor&&(!secondaryKey||nextSecondary!<=secondaryCursor!)))throw new Error("advice_cursor_invalid");cursor=next;secondaryCursor=nextSecondary;
  }
}
/**
 * Cost-free stock projection. Sealed lots already include materialized sealed bottles, so only open
 * bottles with wine left are read beside them: empty, closed and sealed bottle rows never leave the database, however long
 * a venue has tracked its bottles. With `packageId` every read is limited to that one wine.
 */
export async function readAdviceCandidates(client: ReceivingDb, scope: AdviceScope, packageId?: string): Promise<AdviceCandidate[]> {
  const only = packageId === undefined ? null : adviceId.parse(packageId);
  const onlyIn = (column: string): Filter[] => only === null ? [] : [[column, only]];
  const [lots, bottles, assertions] = await Promise.all([
    // The lot view has no package column of its own; the package is part of its identity snapshot.
    pages(client,"pilot_stock_lots","lot_id,owner_tenant_id,venue_id,custody_location_id,package_count,identity_snapshot","lot_id",scope,{ secondaryKey:"custody_location_id", filters:onlyIn("identity_snapshot->>package_id") }),
    pages(client,"pilot_stock_bottles","bottle_id,owner_tenant_id,venue_id,package_id,status,remaining_ml,identity_snapshot","bottle_id",scope,{ filters:[["status","open"], ...onlyIn("package_id")], above0:"remaining_ml" }),
    pages(client,"pilot_wine_fact_assertions","id,owner_tenant_id,venue_id,package_id,source_kind,source_ref,observed_at,recorded_at,rights,consent,facts","id",scope,{ filters:onlyIn("package_id") }),
  ]);
  const candidates = new Map<string,AdviceCandidate>(); const seen = new Set<string>();
  const checkScope = (tenant: string, venue: string | null) => { if (tenant !== scope.tenantId || venue !== scope.venueId) throw new Error("advice_scope_mismatch"); };
  function candidate(value: unknown) { const i = identitySchema.parse(value); if (only !== null && i.package_id !== only) throw new Error("advice_identity_mismatch"); const current = candidates.get(i.package_id);
    const identity = { packageId:i.package_id,producerName:i.producer_name,wineName:i.wine_name,vintageKind:i.vintage_kind,vintageYear:i.vintage_year,volumeMl:i.volume_ml };
    if (current) { if (JSON.stringify(identity) !== JSON.stringify({ packageId:current.packageId,producerName:current.producerName,wineName:current.wineName,vintageKind:current.vintageKind,vintageYear:current.vintageYear,volumeMl:current.volumeMl })) throw new Error("advice_identity_mismatch"); return current; }
    const next: AdviceCandidate = { ...identity,sealedPackages:0,openBottles:0,evidence:[] }; candidates.set(i.package_id,next); return next;
  }
  for (const raw of lots) { const r = z.object({ lot_id:adviceId,custody_location_id:adviceId,owner_tenant_id:adviceId,venue_id:adviceId.nullable(),package_count:z.number().int().nonnegative(),identity_snapshot:z.unknown() }).parse(raw);
    checkScope(r.owner_tenant_id,r.venue_id); const lotLocation=`${r.lot_id}:${r.custody_location_id}`; if(seen.has(lotLocation))throw new Error("advice_duplicate_row");seen.add(lotLocation); if (r.package_count > 0) candidate(r.identity_snapshot).sealedPackages += r.package_count; }
  for (const raw of bottles) { const r = z.object({ bottle_id:adviceId,owner_tenant_id:adviceId,venue_id:adviceId.nullable(),package_id:adviceId,status:z.enum(["sealed","open","closed"]),remaining_ml:z.number().int().nonnegative(),identity_snapshot:identitySchema }).parse(raw);
    checkScope(r.owner_tenant_id,r.venue_id); if (seen.has(r.bottle_id) || r.package_id !== r.identity_snapshot.package_id) throw new Error("advice_identity_mismatch"); seen.add(r.bottle_id); if (r.status === "open" && r.remaining_ml > 0) candidate(r.identity_snapshot).openBottles += 1; }
  for (const raw of assertions) { const r = z.object({ id:adviceId,owner_tenant_id:adviceId,venue_id:adviceId.nullable(),package_id:adviceId,source_kind:evidenceSchema.shape.sourceKind,source_ref:z.string(),observed_at:z.string(),recorded_at:z.string(),rights:z.literal("owner-provided"),consent:z.literal(true),facts:wineFactsSchema }).parse(raw);
    checkScope(r.owner_tenant_id,r.venue_id); if (seen.has(r.id) || Date.parse(r.observed_at) > Date.parse(r.recorded_at)) throw new Error("advice_evidence_invalid"); seen.add(r.id);
    candidates.get(r.package_id)?.evidence.push(evidenceSchema.parse({ assertionId:r.id,packageId:r.package_id,sourceKind:r.source_kind,sourceRef:r.source_ref,observedAt:r.observed_at,recordedAt:r.recorded_at,facts:r.facts })); }
  if (candidates.size > 1000) throw new Error("advice_stock_too_large");
  return [...candidates.values()].sort((a,b) => a.producerName.localeCompare(b.producerName) || a.wineName.localeCompare(b.wineName) || a.packageId.localeCompare(b.packageId)).map(c => adviceCandidateSchema.parse(c));
}
