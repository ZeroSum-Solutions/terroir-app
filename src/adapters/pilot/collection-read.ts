import { z } from "zod";
import type { ReceivingDb } from "./receiving-catalog";
import { collectionWorkspaceSchema, identitySchema, collectionIdSchema, collectionTextSchema, MAX_COLLECTION_ROWS, COLLECTION_READ_PAGE_SIZE } from "@/domains/pilot/collection/contract";
import type { PersonalScopeResolution } from "@/lib/pilot/collection-scope";
const id = collectionIdSchema;
async function pages(client: ReceivingDb, table: string, columns: string, key: string, ownerKey: string, tenantId: string) {
    const rows: unknown[] = [];
    let cursor: string | undefined;
    for (;;) {
        let query = client.from(table).select(columns).eq(ownerKey, tenantId).order(key).range(0, COLLECTION_READ_PAGE_SIZE - 1);
        if(table==="pilot_stock_bottles"||table==="custody_locations")query=query.is("venue_id",null);
        if (table === "custody_locations") query = query.eq("active", true);
        if (cursor)
            query = query.gt(key, cursor);
        const { data, error } = await query;
        if (error || !Array.isArray(data) || data.length > COLLECTION_READ_PAGE_SIZE || rows.length + data.length > MAX_COLLECTION_ROWS)
            throw new Error("collection_unavailable");
        rows.push(...data);
        if (data.length === 0)
            return rows;
        const next = id.parse(z.record(z.string(), z.unknown()).parse(data[data.length - 1])[key]);
        if (cursor && next <= cursor)
            throw new Error("collection_cursor_invalid");
        cursor = next;
    }
}
export async function readCollection(client: ReceivingDb, resolution: Extract<PersonalScopeResolution, {
    kind: "resolved";
}>, options: { inventoryOnly?: boolean } = {}) {
    const tenantId = resolution.context.tenantId;
    // Scalar snapshots need only authoritative bottles and active place hierarchy.
    const [bottles, locations, identities, photos] = await Promise.all([
        pages(client, "pilot_stock_bottles", "bottle_id,owner_tenant_id,venue_id,lot_id,wine_id,package_id,remaining_ml,state_version,status,custody_location_id,identity_snapshot", "bottle_id", "owner_tenant_id", tenantId),
        pages(client, "custody_locations", "id,tenant_id,venue_id,parent_location_id,kind,name,active", "id", "tenant_id", tenantId),
        // The saved wines with the vintage as it was last corrected. The assertions keep what was typed first.
        options.inventoryOnly ? Promise.resolve([]) : pages(client, "collection_wines", "owner_tenant_id,package_id,identity_snapshot", "package_id", "owner_tenant_id", tenantId),
        options.inventoryOnly ? Promise.resolve([]) : pages(client, "collection_photos", "id,owner_tenant_id,bottle_id,semantics,captured_at,recorded_at", "id", "owner_tenant_id", tenantId),
    ]);
    const rows = bottles.map((value) => {
        const r = z.object({ bottle_id: id, owner_tenant_id: id, venue_id: z.null(), lot_id: id, wine_id: id, package_id: id, remaining_ml: z.number(), state_version: z.number(), status: z.enum(["sealed", "open", "closed"]), custody_location_id: id, identity_snapshot: identitySchema }).parse(value);
        if (r.owner_tenant_id !== tenantId || r.package_id !== r.identity_snapshot.package_id || r.wine_id !== r.identity_snapshot.wine_id)
            throw new Error("collection_scope_mismatch");
        return { id: r.bottle_id, lotId: r.lot_id, locationId: r.custody_location_id, stateVersion: r.state_version, status: r.status, remainingMl: r.remaining_ml, identity: r.identity_snapshot };
    });
    const locationRows = locations.map((value) => { const r = z.object({ id, tenant_id: id, venue_id: z.null(), parent_location_id: id.nullable(), kind: z.enum(["personal_cellar", "room", "bin"]), name: collectionTextSchema, active: z.boolean() }).parse(value); if (r.tenant_id !== tenantId)
        throw new Error("collection_scope_mismatch"); return r; }).filter(r => r.active).map(r => ({ id: r.id, name: r.name, parentId: r.parent_location_id, kind: r.kind }));
    const identityRows = identities.map(value => { const r = z.object({ owner_tenant_id: id, package_id: id, identity_snapshot: identitySchema }).parse(value); if (r.owner_tenant_id !== tenantId || r.package_id !== r.identity_snapshot.package_id)
        throw new Error("collection_scope_mismatch"); return r.identity_snapshot; });
    const bottleIds = new Set(rows.map(bottle => bottle.id));
    const photoRows = photos.map(value => { const r = z.object({ id, owner_tenant_id: id, bottle_id: id, semantics: z.enum(["exact_bottle", "label", "representative"]), captured_at: z.string(), recorded_at: z.string() }).parse(value); if (r.owner_tenant_id !== tenantId)
        throw new Error("collection_scope_mismatch"); return { id: r.id, bottleId: r.bottle_id, semantics: r.semantics, capturedAt: r.captured_at, recordedAt: r.recorded_at }; }).filter(photo=>bottleIds.has(photo.bottleId));
    return collectionWorkspaceSchema.parse({ actorUserId: resolution.actorUserId, scope: { tenantId, actorId: resolution.actorId }, tenantName: resolution.context.tenantName, bottles: rows, locations: locationRows, identities: identityRows, photos: photoRows });
}
