import {expect,it} from "vitest";
import type {CollectionWorkspace} from "@/domains/pilot/collection/contract";
import {tonightPicks} from "./tonight";
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const identity = { package_id: id(8), wine_id: id(9), producer_name: 'Estate', wine_name: 'Syrah',
  vintage_kind: "year" as const, vintage_year: 2021, volume_ml: 750 };
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "Private",
  locations: [{ id: id(6), name: "Bin A", kind: "personal_cellar", parentId: null }, { id: id(16), name: "Bin B", kind: "bin", parentId: id(6) }],
  bottles: [{ id: id(15), lotId: id(7), locationId: id(16), stateVersion: 2, status: "open", remainingMl: 400, identity },
    { id: id(5), lotId: id(7), locationId: id(6), stateVersion: 0, status: "sealed", remainingMl: 750, identity }],
  identities: [identity], photos: [{ id: id(30), bottleId: id(5), semantics: "label", capturedAt: "private-photo-time", recordedAt: "private-photo-time" }] };
it("matches only available bottles with confirmed locations",()=>{
  expect(tonightPicks(data,"Steak").map(row=>row.location)).toEqual(["Bin A / Bin B","Bin A"]);
  expect(tonightPicks(data,"Fish")).toEqual([]);
  expect(tonightPicks({...data,bottles:[
    {...data.bottles[0],remainingMl:0},
    {...data.bottles[1],status:"closed"},
    {...data.bottles[1],locationId:id(700)},
  ]},"Steak")).toEqual([]);
});
