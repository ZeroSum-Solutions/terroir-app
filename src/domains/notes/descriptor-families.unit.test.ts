// The seeded vocabulary is checked against the UI's family list by the pgTAP suite
// supabase/tests/descriptor_families.test.sql, which carries its own copy of the list
// in pg_temp.ui_families(). This test keeps that copy equal to DESCRIPTOR_FAMILIES, so
// the database check cannot drift from the list the composer groups chips by.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DESCRIPTOR_FAMILIES, isDescriptorFamily } from "./descriptor-families";

const suitePath = path.join(process.cwd(), "supabase/tests/descriptor_families.test.sql");

function suiteFamilies(): string[] {
  const sql = readFileSync(suitePath, "utf8");
  const match = /function pg_temp\.ui_families\(\)[^$]*\$\$\s*select array\[([^\]]*)\]/.exec(sql);
  if (!match) throw new Error("pg_temp.ui_families() not found in the descriptor families suite");
  return [...match[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

describe("descriptor family list", () => {
  it("is the list the database suite checks the seeded vocabulary against", () => {
    expect(suiteFamilies()).toEqual([...DESCRIPTOR_FAMILIES]);
  });

  it("recognises each declared family and nothing else", () => {
    expect(DESCRIPTOR_FAMILIES.every((f) => isDescriptorFamily(f))).toBe(true);
    expect(isDescriptorFamily("colour")).toBe(false);
  });
});
