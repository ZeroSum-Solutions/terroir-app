import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("./cost-api", async (original) => ({ ...await original<typeof import("./cost-api")>(), loadCostPermission: async () => false }));
import { id } from "@/domains/custody/fixtures.test-helper";
import { editDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { readDeliveryDraftSnapshot, saveDeliveryDraftAgainst } from "@/domains/pilot/receiving/delivery-storage";
import { lookupApprovedProduct } from "@/domains/pilot/receiving/lookup";
import { reviewedPackageSchema } from "@/domains/pilot/receiving/review-draft";
import type { ApprovedCatalogRow } from "@/domains/pilot/receiving/types";
import { useReceiving } from "./use-receiving";

/** What a search may choose by itself, and what it asks about. The real lookup answers. */
const partition = { actorUserId: id(90), businessId: id(1), venueId: id(2) }, scope = { ...partition, businessName: "Business", venueName: "Venue", role: "staff" };
const wine = (producerName: string, wineName: string, n = 1): ApprovedCatalogRow => ({ approvalId: id(300 + n), businessId: scope.businessId, venueId: scope.venueId, packageId: id(400 + n), packageKind: "bottle", volumeMl: 750,
  releaseId: id(500 + n), vintageKind: "year", vintageYear: 2019, wineId: id(600 + n), wineName, producerId: id(700 + n), producerName, countryCode: null });
let root: Root, latest: ReturnType<typeof useReceiving>, catalog: ApprovedCatalogRow[], beforeAnswer: () => void;

function Screen() { const current = useReceiving(scope); useLayoutEffect(() => { latest = current; }); return null; }
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear(); catalog = []; beforeAnswer = () => {};
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => {
    if (!raw.includes("/receiving/lookup")) return Response.json({ scope });
    const result = await lookupApprovedProduct({ scope: scope as never, text: new URL(raw, "http://localhost").searchParams.get("q")! }, { catalog: { listApproved: async () => catalog } });
    const plain = (row: unknown) => reviewedPackageSchema.strip().parse(row); beforeAnswer();
    return Response.json({ scope, result: result.kind === "exact" ? { ...result, candidate: plain(result.candidate) } : result.kind === "ambiguous" ? { ...result, candidates: result.candidates.map(plain), truncated: false, totalCandidates: result.candidates.length } : result });
  }));
  root = createRoot(document.createElement("div")); await act(async () => root.render(<Screen />)); await settle();
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
async function settle() { for (let turn = 0; turn < 4; turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); }
/** Loads a list of one row and opens it in the search. */
async function open(cells: string, header = "Producer,Wine,Vintage,Size,Qty,Invoice") {
  await act(async () => { expect(latest.delivery.importText(`${header}\n${cells}`)).toBe(true); });
  await act(async () => { expect(latest.delivery.select(latest.delivery.draft!.rows[0].id)).toBe(true); });
}
async function search(words?: string) {
  if (words !== undefined) await act(async () => latest.setQuery(words));
  await act(async () => latest.search({ preventDefault() {} } as never)); await settle();
}
const chosen = () => latest.delivery.draft?.rows[0]?.candidate?.wineName ?? null;
/** Nothing is chosen, here or in what the browser keeps, and the wine is on offer. */
function asked(wineName: string) {
  expect(latest.lookup).toMatchObject({ kind: "ambiguous", candidates: [{ wineName }] }); expect(latest.attempt).toBeNull(); expect(chosen()).toBeNull(); expect(JSON.stringify(localStorage)).not.toContain("approvalId");
}

it.each([
  ["adds the year and the size", "Hill Farm,Red,,,6,INV-7", "Hill Farm Red 2019 750 ml"], ["writes the size another way", "Hill Farm,Red,2019,75cl,6,INV-7", "Hill Farm Red 2019 750 ml"],
  ["leaves out the pack", "Hill Farm,Red,2019,6x750 ml,6,INV-7", "Hill Farm Red 2019 750ml"], ["moves a year out of the name", "Hill Farm,2019 Red,,,6,INV-7", "Hill Farm Red 2019 750 ml"],
])("asks about a wine that is split another way, also when the person %s", async (_what, cells, words) => {
  catalog = [wine("Hill", "Farm Red")]; await open(cells); await search(words); asked("Farm Red");
  await act(async () => latest.chooseCandidate((latest.lookup as { candidates: Parameters<typeof latest.chooseCandidate>[0][] }).candidates[0])); expect(chosen()).toBe("Farm Red");
});
it("takes a wine at once when the names agree and the person adds the year and the size", async () => {
  catalog = [wine("Château Hill Farm", "Red")]; await open("Ch. Hill Farm,Red,,,6,INV-7"); await search("Chateau Hill Farm Red 2019 750 ml"); expect(chosen()).toBe("Red");
});
it("takes a wine at once when the wine column repeats the producer", async () => {
  catalog = [wine("Hill Farm", "Red")]; await open("Hill Farm,Hill Farm Red,2019,750 ml,6,INV-7"); await search("Hill Farm Red 2019 750 ml"); expect(chosen()).toBe("Red");
});
it("takes a really different wine at once", async () => {
  catalog = [wine("Hill", "Farm Red"), wine("Third House", "Another", 2), wine("Κτήμα", "Βήτα", 3)]; await open("Hill Farm,Red,2019,750 ml,6,INV-7"); await search("Third House Another 2019 750 ml"); expect(chosen()).toBe("Another");
  await search("Κτήμα Βήτα 2019 750 ml"); expect(chosen()).toBe("Βήτα");
});
it.each([
  ["Casa", "Red", "Casa,Red 北,2019,750 ml,6,INV-7", undefined], ["Casa", "Red", "Casa,Red 北,2019,750 ml,6,INV-7", "Casa Red 2019 750 ml"], ["Casa", "Red", "Casa,北 Red,2019,750 ml,6,INV-7", undefined], ["Κτήμα", "Άλφα", "Κτήμα,Άλφα Βήτα,2019,750 ml,6,INV-7", undefined],
])("asks about %s / %s for %s, searched as %s: a word in another script is part of the name", async (producer, name, cells, words) => {
  catalog = [wine(producer, name)]; await open(cells); await search(words); asked(name);
});
it("asks about a word in another script without a list, or without a producer column", async () => {
  catalog = [wine("Casa", "Red")]; await search("Casa Red 北 2019 750 ml"); asked("Red");
  await open("Casa Red 北 2019 750 ml,6,INV-7", "Product,Qty,Invoice"); await search(); asked("Red");
});
it.each([undefined, "Hill Farm Red 2019 750ml"])("asks before the ordered wine goes back on a row where another one came, searched as %s", async (words) => {
  catalog = [wine("Hill Farm", "Red"), wine("Third House", "Another", 2)]; await open("Hill Farm,Red,2019,750 ml,6,INV-7"); await act(async () => { latest.delivery.edit({ disposition: "substitution" }); });
  await search(words); asked("Red"); await search("Third House Another 2019 750 ml"); expect(chosen()).toBe("Another");
});
it("shows and keeps no choice when another window changed the row before the answer", async () => {
  catalog = [wine("Hill Farm", "Red")]; await open("Hill Farm,Red,2019,750 ml,6,INV-7");
  beforeAnswer = () => { const other = readDeliveryDraftSnapshot(partition, () => id(99)); saveDeliveryDraftAgainst(other, { ...other.value, rows: other.value.rows.map((row) => editDeliveryRow(row, { accepted: "2" })) }); };
  await search(); expect(latest.notice).toContain("couldn’t keep the wine you found"); expect(latest.attempt).toBeNull(); expect(latest.lookup).toBeNull(); expect(chosen()).toBeNull(); expect(JSON.stringify(localStorage)).not.toContain("approvalId");
});
