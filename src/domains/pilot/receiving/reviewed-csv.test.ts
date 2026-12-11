import { describe, expect, it } from "vitest";
import { parseReceivingCsv } from "./reviewed-csv";
describe("bounded CSV review without identity inference", () => {
  it("reads escaped quotes/commas and keeps formula-like references as inert text", () => {
    const rows = parseReceivingCsv('product,package_count,source_ref\r\n"Producer, \"\"Wine\"\"",6,=SUM(A1:A4)\r\n');
    expect(rows).toEqual([{ row: 2, product: 'Producer, "Wine"', packageCount: "6", sourceRef: "=SUM(A1:A4)", issues: [] }]);
    expect(rows[0]).not.toHaveProperty("packageId");
  });
  it("rejects malformed/header/size/row bounds and surfaces invalid numeric rows for review", () => {
    for (const text of ['x,y,z\na,1,r', 'product,package_count,source_ref\n"unclosed,1,r', 'product,package_count,source_ref\n"x"x,1,r', "a".repeat(65537),
      'product,package_count,source_ref\n' + 'a,1,r\n'.repeat(101)]) expect(() => parseReceivingCsv(text)).toThrow();
    for (const count of ["=1+2", "1e3", "0x10", "1.5", "-1", "0", "2147483648"]) expect(parseReceivingCsv(`product,package_count,source_ref\na,${count},r`)[0].issues).toContain("Enter a positive whole package count.");
  });
});
