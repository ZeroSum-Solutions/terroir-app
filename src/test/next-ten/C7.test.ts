import { describe, expect, it } from "vitest";
import { createInventoryCsv, inventoryRows } from "@/domains/custody/inventory-export";
import { exportWorkspace, exportPlaces, exportLot, exportBottle, id } from "@/domains/custody/inventory-export.fixtures.test-helper";

describe("C7 actual inventory implementation source criterion",()=>{
 it("keeps moved exact bottles and persisted zeros additive once, then refuses concurrent inconsistent observations",()=>{
  const data={...exportWorkspace(),lots:[exportLot(id(21),0),exportLot(id(22),1)],bottles:[exportBottle(6,"sealed",id(22)),exportBottle(7,"open",id(21)),exportBottle(9,"closed")]};
  const rows=inventoryRows(data,exportPlaces).rows;expect(rows.reduce((n,r)=>n+r.sealedPackages,0)).toBe(1);expect(rows.reduce((n,r)=>n+r.openBottles,0)).toBe(1);
  expect(rows.filter(r=>r.kind==="sealed_remainder").every(r=>r.sealedPackages===0)).toBe(true);
  const file=createInventoryCsv(data,exportPlaces);expect(file.csv).toContain("Multiquery observation");expect(file.csv).not.toContain(id(9));
  expect(()=>createInventoryCsv({...data,lots:[exportLot(id(21),0),exportLot(id(22),0)]},exportPlaces)).toThrow("inventory_concurrent_sealed_conflict");
 });
});
