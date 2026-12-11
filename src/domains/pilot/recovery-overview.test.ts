import { describe, expect, it } from "vitest";
import { adviceSummary, collectionSummary, physicalSummary, posSummary, correctionSummary, readOnlyStorage, receivingSummary, UNKNOWN_RECOVERY } from "./recovery-overview";
import { id, scope, bottle } from "@/domains/custody/fixtures.test-helper";
import { physicalRecoveryKey, freezePhysicalRequest, retainPhysicalOutcome, type RecoveryStorage } from "@/domains/custody/physical-recovery";
import { createServiceCommand } from "@/domains/custody/physical-command";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { collectionStorageKey } from "./collection/recovery";
import type { CollectionWorkspace } from "./collection/contract";
import { adviceStorageKey, emptyAssertion } from "./advice/recovery";
function store() { const values = new Map<string, string>(); const readKeys: string[] = []; let writes = 0; const storage: RecoveryStorage = { getItem: key => { readKeys.push(key); return values.get(key) ?? null; }, setItem: (key, value) => { writes++; values.set(key, value); }, removeItem: key => { writes++; values.delete(key); } }; return { values, readKeys, storage, writes: () => writes }; }
const fresh: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "Synthetic", venueName: "Room" }, bottles: [], lots: [] };
const collection: CollectionWorkspace = { actorUserId: id(90), scope: { tenantId: id(1), actorId: id(2) }, tenantName: "Owner", bottles: [], locations: [], identities: [], photos: [] };
const advice = { actorUserId: id(90), ...scope };
function request(): PhysicalRequest { const command = createServiceCommand(bottle, scope, { kind: "pour", operationKey: id(20), amountMl: 125 }); return { version: 1, actorUserId: id(90), scope, operationKey: id(20), action: "service", command }; }
describe("read-only scoped recovery summaries", () => {
  it("checks only exact current actor and scope keys and never writes", () => {
    const target = store(); const r = request(); freezePhysicalRequest(target.storage, "service", r, null); const before = target.writes();
    expect(physicalSummary(readOnlyStorage(target.storage), fresh, "service").status).toBe("retained");
    expect(target.writes()).toBe(before); expect(target.readKeys.every(key => key.includes(id(90)) && key.includes(scope.actorId))).toBe(true);
  });
  it("keeps stale and conflict attempts distinct from confirmation", () => {
    const target = store(); const r = request(); freezePhysicalRequest(target.storage, "service", r, null); retainPhysicalOutcome(target.storage, "service", r, "stale");
    expect(physicalSummary(target.storage, fresh, "service")).toMatchObject({ status: "review" });
  });
  it("reports corrupt and foreign-bound journals as unknown without displaying payload", () => {
    const target = store(); const key = physicalRecoveryKey(fresh.actorUserId, scope, "service"); target.values.set(key, '{"sourceRef":"PRIVATE"}');
    expect(physicalSummary(target.storage, fresh, "service")).toEqual(UNKNOWN_RECOVERY);
    freezePhysicalRequest(store().storage, "service", request(), null);
    expect(JSON.stringify(physicalSummary(target.storage, fresh, "service"))).not.toContain("PRIVATE");
  });
  it("reports inaccessible storage as unknown", () => { expect(physicalSummary(null, fresh, "service")).toEqual(UNKNOWN_RECOVERY); expect(collectionSummary(null, collection)).toEqual(UNKNOWN_RECOVERY); expect(adviceSummary(null, advice)).toEqual(UNKNOWN_RECOVERY); expect(posSummary(null, id(90), scope)).toEqual(UNKNOWN_RECOVERY); expect(correctionSummary(null, { actorUserId: id(90), businessId: scope.tenantId, venueId: scope.venueId })).toEqual(UNKNOWN_RECOVERY); });
  it("refuses an unknown collection journal status", () => { const target = store(); target.values.set(collectionStorageKey(collection.actorUserId, collection.scope.tenantId, collection.scope.actorId), JSON.stringify({ status: "probably_saved" })); expect(collectionSummary(target.storage, collection)).toEqual(UNKNOWN_RECOVERY); });
  it("never reads a different collector's journal", () => { const target = store(); target.values.set(collectionStorageKey(id(99), collection.scope.tenantId, collection.scope.actorId), "PRIVATE"); expect(collectionSummary(target.storage, collection).status).toBe("none"); expect(target.readKeys.some(key => key.includes(id(99)))).toBe(false); });
  it("uses the advice validator for both drafts and unknown schema", () => { const target = store(); expect(adviceSummary(target.storage, advice).status).toBe("none"); target.values.set(adviceStorageKey(advice), "bad"); expect(adviceSummary(target.storage, advice)).toEqual(UNKNOWN_RECOVERY); });
  it("reports pending receiving before any editable draft details", () => { const target = store(); const partition = { actorUserId: id(90), businessId: scope.tenantId, venueId: scope.venueId }; expect(receivingSummary(target.storage, partition, "pending").status).toBe("retained"); expect(receivingSummary(target.storage, partition, "blocked").status).toBe("unknown"); });
  it("makes mutation methods fail explicitly", () => { const target = store(); const facade = readOnlyStorage(target.storage); expect(() => facade.setItem("anything", "value")).toThrow("read_only_overview"); expect(() => facade.removeItem("anything")).toThrow("read_only_overview"); expect(target.writes()).toBe(0); });
  it("reports a shortlist-only discovery draft without exposing its wine IDs or mutating storage",()=>{
    const target=store();target.values.set(adviceStorageKey(advice),JSON.stringify({scope:advice,query:"",task:"pairing",assertion:emptyAssertion(),selectedPackageIds:[id(88)],journal:null}));
    const summary=adviceSummary(readOnlyStorage(target.storage),advice);expect(summary.status).toBe("draft");expect(JSON.stringify(summary)).not.toContain(id(88));expect(target.writes()).toBe(0);
  });

});
