import { describe, expect, it } from "vitest";
import { readInventoryPlaces } from "./inventory-export";
import { inventoryDb } from "./inventory-export.fixtures.test-helper";
import { exportPlaces, rawPlace, id, scope } from "@/domains/custody/inventory-export.fixtures.test-helper";

describe("C7 bounded exact venue place read",()=>{
  it("continues past a short first page so a hosted row cap below 1000 cannot truncate places",async()=>{
    const first=rawPlace({...exportPlaces[1],id:id(1000)}),second=rawPlace({...exportPlaces[1],id:id(1001)});
    const db=inventoryDb({custody_locations:[[first],[second]]});
    expect((await readInventoryPlaces(db.client,scope)).map(place=>place.id)).toEqual([id(1000),id(1001)]);
    expect(db.calls).toContainEqual(["custody_locations","gt","id",id(1000)]);
  });
  it("reads complete stable cursor pages with narrow active scoped columns",async()=>{
    const pages=Array.from({length:1001},(_,n)=>rawPlace({...exportPlaces[1],id:id(1000+n)}));
    const db=inventoryDb({custody_locations:[pages.slice(0,1000),pages.slice(1000)]});
    const rows=await readInventoryPlaces(db.client,scope);expect(rows).toHaveLength(1001);
    expect(db.calls).toContainEqual(["custody_locations","gt","id",id(1999)]);
    for(const [column,value] of [["tenant_id",scope.tenantId],["venue_id",scope.venueId],["active",true]])expect(db.calls).toContainEqual(["custody_locations","eq",column,value]);
    expect(db.calls).toContainEqual(["custody_locations","select","id,tenant_id,venue_id,parent_location_id,kind,name,active"]);expect(db.rpc).not.toHaveBeenCalled();
  });
  it("refuses foreign/duplicate/repeated or oversized pages rather than truncating",async()=>{
    for(const rows of [[rawPlace({...exportPlaces[1],venueId:id(99)})],[rawPlace(exportPlaces[1]),rawPlace(exportPlaces[1])],Array.from({length:1001},(_,n)=>rawPlace({...exportPlaces[1],id:id(1000+n)}))]){
      const db=inventoryDb({custody_locations:[rows]});await expect(readInventoryPlaces(db.client,scope)).rejects.toThrow();
    }
    const page=Array.from({length:1000},(_,n)=>rawPlace({...exportPlaces[1],id:id(1000+n)}));
    await expect(readInventoryPlaces(inventoryDb({custody_locations:[page,page]}).client,scope)).rejects.toThrow("inventory_places_cursor_invalid");
  });
});
