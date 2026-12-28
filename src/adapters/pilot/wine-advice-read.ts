import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { DISCOVER_FACT_LIMIT, DISCOVER_WINE_LIMIT, DiscoverTooLargeError } from "@/domains/pilot/advice/limits";
import { pages, readSettledStock, readStockAccess } from "./wine-advice-stock";
import { adviceCandidateSchema, adviceId, evidenceSchema, wineFactsSchema, type AdviceCandidate, type AdviceScope } from "@/domains/pilot/advice/contract";
const identitySchema = z.object({ package_id: adviceId, producer_name: z.string().max(1000), wine_name: z.string().max(1000), vintage_kind: z.enum(["unknown", "non_vintage", "year"]), vintage_year: z.number().int().nullable(), volume_ml: z.number().int().min(50).max(30000),
  // A record that never named its container still counts as stock.
  package_kind: z.string().max(50).nullish().catch(null) });
/** How many wines one read of facts names, so its address stays short. */
const FACT_WINES = 100;
/** How many of those reads run together. A cellar past the limit on facts stops after a few of them. */
const READS_AT_ONCE = 10;
/** Every recorded fact about these wines, and no others: facts about wines that are gone never count towards the limit. */
async function readFacts(client: ReceivingDb, scope: AdviceScope, only: string | null, packageIds: readonly string[]): Promise<unknown[]> {
  const groups = Array.from({ length: Math.ceil(packageIds.length / FACT_WINES) }, (_, i) => packageIds.slice(i * FACT_WINES, (i + 1) * FACT_WINES));
  // The groups share one limit, so a venue far past it stops at the limit and not after reading everything.
  const budget = { left: DISCOVER_FACT_LIMIT };
  const read: unknown[][] = [];
  for (let at = 0; at < groups.length; at += READS_AT_ONCE)
    read.push(...await Promise.all(groups.slice(at, at + READS_AT_ONCE).map(ids => pages(client,"pilot_wine_fact_assertions","id,owner_tenant_id,venue_id,package_id,source_kind,source_ref,observed_at,recorded_at,rights,consent,facts","id",scope,only === null ? { packageIds:ids,budget } : { filters:[["package_id",only]],budget }))));
  return read.flat();
}
/**
 * Cost-free stock projection. Sealed lots already include materialized sealed bottles, so only open
 * bottles with wine left are read beside them: empty, closed and sealed bottle rows never leave the database, however long
 * a venue has tracked its bottles. With `packageId` every read is limited to that one wine.
 * Access is read once more after everything else, so nothing read before it ended is shown after.
 * `withFacts: false` leaves out the recorded facts, for a check that only needs the counts.
 */
export async function readAdviceCandidates(client: ReceivingDb, scope: AdviceScope, packageId?: string, { withFacts = true }: { withFacts?: boolean } = {}): Promise<AdviceCandidate[]> {
  const only = packageId === undefined ? null : adviceId.parse(packageId);
  const { lots, bottles, access } = await readSettledStock(client, scope, only);
  const candidates = new Map<string,AdviceCandidate>(); const seen = new Set<string>();
  const checkScope = (tenant: string, venue: string | null) => { if (tenant !== scope.tenantId || venue !== scope.venueId) throw new Error("advice_scope_mismatch"); };
  function candidate(value: unknown) { const i = identitySchema.parse(value); if (only !== null && i.package_id !== only) throw new Error("advice_identity_mismatch"); const current = candidates.get(i.package_id);
    const identity = { packageId:i.package_id,producerName:i.producer_name,wineName:i.wine_name,vintageKind:i.vintage_kind,vintageYear:i.vintage_year,volumeMl:i.volume_ml };
    const packageKind = i.package_kind ?? null;
    if (current) { if (packageKind && current.packageKind && packageKind !== current.packageKind) throw new Error("advice_identity_mismatch"); current.packageKind ??= packageKind;
      if (JSON.stringify(identity) !== JSON.stringify({ packageId:current.packageId,producerName:current.producerName,wineName:current.wineName,vintageKind:current.vintageKind,vintageYear:current.vintageYear,volumeMl:current.volumeMl })) throw new Error("advice_identity_mismatch"); return current; }
    const next: AdviceCandidate = { ...identity,packageKind,sealedPackages:0,openBottles:0,evidence:[] }; candidates.set(i.package_id,next); return next;
  }
  for (const raw of lots) { const r = z.object({ lot_id:adviceId,custody_location_id:adviceId,owner_tenant_id:adviceId,venue_id:adviceId.nullable(),package_count:z.number().int().nonnegative(),identity_snapshot:z.unknown() }).parse(raw);
    checkScope(r.owner_tenant_id,r.venue_id); const lotLocation=`${r.lot_id}:${r.custody_location_id}`; if(seen.has(lotLocation))throw new Error("advice_duplicate_row");seen.add(lotLocation); if (r.package_count > 0) candidate(r.identity_snapshot).sealedPackages += r.package_count; }
  for (const raw of bottles) { const r = z.object({ bottle_id:adviceId,owner_tenant_id:adviceId,venue_id:adviceId.nullable(),package_id:adviceId,status:z.enum(["sealed","open","closed"]),remaining_ml:z.number().int().nonnegative(),identity_snapshot:identitySchema }).parse(raw);
    checkScope(r.owner_tenant_id,r.venue_id); if (seen.has(r.bottle_id) || r.package_id !== r.identity_snapshot.package_id) throw new Error("advice_identity_mismatch"); seen.add(r.bottle_id); if (r.status === "open" && r.remaining_ml > 0) candidate(r.identity_snapshot).openBottles += 1; }
  if (candidates.size > DISCOVER_WINE_LIMIT) throw new DiscoverTooLargeError();
  for (const raw of withFacts ? await readFacts(client, scope, only, [...candidates.keys()]) : []) { const r = z.object({ id:adviceId,owner_tenant_id:adviceId,venue_id:adviceId.nullable(),package_id:adviceId,source_kind:evidenceSchema.shape.sourceKind,source_ref:z.string(),observed_at:z.string(),recorded_at:z.string(),rights:z.literal("owner-provided"),consent:z.literal(true),facts:wineFactsSchema }).parse(raw);
    checkScope(r.owner_tenant_id,r.venue_id); if (seen.has(r.id) || Date.parse(r.observed_at) > Date.parse(r.recorded_at)) throw new Error("advice_evidence_invalid"); seen.add(r.id);
    candidates.get(r.package_id)?.evidence.push(evidenceSchema.parse({ assertionId:r.id,packageId:r.package_id,sourceKind:r.source_kind,sourceRef:r.source_ref,observedAt:r.observed_at,recordedAt:r.recorded_at,facts:r.facts })); }
  if (await readStockAccess(client, scope) !== access) throw new Error("advice_stock_changing");
  return [...candidates.values()].sort((a,b) => a.producerName.localeCompare(b.producerName) || a.wineName.localeCompare(b.wineName) || a.packageId.localeCompare(b.packageId)).map(c => adviceCandidateSchema.parse(c));
}
