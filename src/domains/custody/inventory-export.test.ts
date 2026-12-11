import { describe, expect, it } from "vitest";
import { createInventoryCsv, inventoryRows, INVENTORY_CSV_HEADERS, INVENTORY_EXPORT_NOTICE } from "./inventory-export";
import { exportWorkspace, exportPlaces, exportLot, exportBottle, id, scope } from "./inventory-export.fixtures.test-helper";
import { parseReceivingCsvTable } from "@/domains/pilot/receiving/reviewed-csv";

describe("C7 observed additive inventory", () => {
  it("counts sealed ledger quantity once by exact lot/place, never repeated whole-lot materializedCount", () => {
    const { rows } = inventoryRows(exportWorkspace(), exportPlaces);
    expect(rows).toHaveLength(5); expect(rows.filter(r => r.bottleId)).toHaveLength(3);
    expect(rows.reduce((n,r) => n+r.sealedPackages,0)).toBe(4); expect(rows.reduce((n,r) => n+r.openBottles,0)).toBe(1); expect(rows.reduce((n,r) => n+r.openMl,0)).toBe(400);
    expect(rows.filter(r => r.kind === "sealed_remainder").map(r => [r.locationId,r.sealedPackages])).toEqual([[id(21),2],[id(22),0]]);
    expect(rows.find(r => r.bottleId === id(8))).toMatchObject({ locationId: id(22), pathIds: [id(20),id(22)] });
    expect(rows.some(r => r.bottleId === id(9))).toBe(false);
  });
  it("retains real zero/empty observations, stable identities/order and honest UTC multiquery metadata", () => {
    const data = exportWorkspace(), forward = createInventoryCsv(data, exportPlaces), reversed = createInventoryCsv({ ...data, bottles: [...data.bottles].reverse(), lots: [...data.lots].reverse() }, [...exportPlaces].reverse());
    expect(forward).toEqual(reversed); expect(forward.filename).toBe(`terroir-inventory-${scope.venueId}-20261015T060003Z.csv`);
    const parsed = parseReceivingCsvTable(forward.csv); expect(parsed[0]).toEqual([...INVENTORY_CSV_HEADERS]); expect(parsed.every(r=>r.length===INVENTORY_CSV_HEADERS.length)).toBe(true);
    expect(parsed[1]).toContain("observation"); expect(parsed[1]).toContain("false"); expect(parsed[1]).toContain(INVENTORY_EXPORT_NOTICE);
    expect(createInventoryCsv({ ...data, lots: [], bottles: [] }, []).rowCount).toBe(0);
    const zero = inventoryRows({ ...data, lots: [exportLot(id(21),0)], bottles: [exportBottle(7,"open"),exportBottle(9,"closed")] }, exportPlaces).rows;
    expect(zero.find(r=>r.kind==="sealed_remainder")?.sealedPackages).toBe(0); expect(zero.reduce((n,r)=>n+r.openMl,0)).toBe(400);
  });
  it("refuses duplicate/cross-scope/incomplete/concurrently inconsistent reads without clamping", () => {
    const data = exportWorkspace();
    for (const broken of [{...data,bottles:[...data.bottles,data.bottles[0]]},{...data,lots:[...data.lots,data.lots[0]]},
      {...data,lots:[exportLot(id(21),0),exportLot(id(22),1)]},{...data,lots:[]},{...data,observation:undefined},
      {...data,lots:[{...data.lots[0],venueId:id(99)}]}, {...data,lots:[{...data.lots[0],identity:{...data.lots[0].identity,wineName:"Other"}},data.lots[1]]}]) expect(()=>inventoryRows(broken,exportPlaces)).toThrow();
    for (const places of [exportPlaces.slice(1),[...exportPlaces,exportPlaces[1]],exportPlaces.map(p=>p.id===id(21)?{...p,parentId:id(21)}:p),exportPlaces.map(p=>p.id===id(21)?{...p,name:"Changed during read"}:p)]) expect(()=>inventoryRows(data,places)).toThrow();
  });
  it("handles 250 exact targets and refuses 10001 source rows", () => {
    const data=exportWorkspace(), places=[exportPlaces[0],...Array.from({length:250},(_,n)=>({...exportPlaces[1],id:id(1000+n)}))];
    const lots=places.slice(1).map((p,n)=>exportLot(p.id,n%3,id(2000+n)));
    expect(inventoryRows({...data,lots,bottles:[]},places).rows).toHaveLength(250);
    expect(()=>inventoryRows({...data,lots:Array.from({length:10001},(_,n)=>exportLot(id(21),1,id(2000+n))),bottles:[]},exportPlaces)).toThrow();
  });
  it("quotes multiline/quoted labels and neutralizes normalized or control-prefixed formulas without private fields", () => {
    const data=exportWorkspace(), identity={...data.lots[0].identity,wineName:'\t＝HYPERLINK("bad")\nWine',producerName:' @SUM(1,2)'};
    const csv=createInventoryCsv({...data,context:{...data.context,venueName:'Venue "A"\nTwo'},bottles:[],lots:[{...exportLot(),identity}]},exportPlaces).csv;
    const parsed=parseReceivingCsvTable(csv); expect(parsed[1][7]).toBe('Venue "A"\nTwo'); expect(parsed[2][19]).toBe("'"+identity.wineName); expect(parsed[2][18]).toBe("'"+identity.producerName);
    expect(csv).not.toMatch(/cost|photo_url|SECRET_|source_ref|https?:\/\//i); // notice deliberately says no cost fields, rather than adding a cost column.
  });
});
