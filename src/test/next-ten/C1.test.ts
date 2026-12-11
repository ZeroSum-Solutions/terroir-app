import {describe,it,expect} from "vitest";
import {buildPosExceptions, filterPosExceptions, actionablePosSales, POS_EXCEPTION_FILTERS} from "@/domains/pilot/pos/exceptions";
import {exceptionWorkspace} from "@/domains/pilot/pos/exceptions.fixtures.test-helper";
import {posWorkspaceSchema} from "@/domains/pilot/pos/contract";
// SOURCE ONLY: actual classifier and wire-parser regression. SQL/Auth/HTTP,
// mobile browser no-write proof and independent Max review are separate gates.
describe("C1 source contract",()=>{
 it("reloads the real DTO and preserves unique identity counts without mutating evidence",()=>{
  const wire=JSON.stringify(exceptionWorkspace());const first=buildPosExceptions(posWorkspaceSchema.parse(JSON.parse(wire)));const reload=buildPosExceptions(posWorkspaceSchema.parse(JSON.parse(wire)));
  expect(first).toEqual(reload);if(first.status!=="available")throw new Error(first.reason);
  expect(first.counts).toEqual({all:11,unlinked_sales:2,unmatched_pours:2,reversed_links:1,ambiguous_revisions:2,commercial_status:2,undone_pours:1});
  for(const filter of POS_EXCEPTION_FILTERS){const rows=filterPosExceptions(first,filter);expect(rows).toHaveLength(first.counts[filter]);expect(new Set(rows.map(r=>r.key)).size).toBe(rows.length);}
  expect(actionablePosSales(JSON.parse(wire))).toHaveLength(2);expect(JSON.stringify(exceptionWorkspace())).toBe(wire);
 });
});
