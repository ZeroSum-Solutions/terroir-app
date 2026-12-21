import { describe, expect, it } from "vitest";
import { generateToastCsv } from "./toast-csv";

describe("generateToastCsv", () => {
  it("formats headers and normal rows in Toast bulk import format", () => {
    const csv = generateToastCsv([
      {
        name: "Reserve",
        producer: "Acme",
        vintage: 2020,
        varietal: "Cabernet",
        bottlePrice: 80,
      },
    ]);

    expect(csv).toBe(
      [
        "Name,Menu Group,Menu Subgroup,Price,POS Name,SKU,Item Type",
        "Acme Reserve 2020,Wine,Cabernet,80.00,Reserve 2020,,Item",
      ].join("\n"),
    );
  });

  it("quotes fields containing carriage returns, newlines, commas, or quotes", () => {
    const csv = generateToastCsv([
      {
        name: "Line1\rLine2",
        producer: "Acme, Inc.",
        vintage: null,
        varietal: 'Cab "Reserve"\nValley',
        bottlePrice: null,
      },
    ]);

    expect(csv).toBe(
      [
        "Name,Menu Group,Menu Subgroup,Price,POS Name,SKU,Item Type",
        '"Acme, Inc. Line1\rLine2",Wine,"Cab ""Reserve""\nValley",,"Line1\rLine2",,Item',
      ].join("\n"),
    );
  });

  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\tformula", "\rformula"])(
    "neutralizes leading formula trigger %j across exported text columns",
    (trigger) => {
      const csv = generateToastCsv([
        {
          name: trigger,
          producer: "",
          vintage: null,
          varietal: trigger,
          bottlePrice: 45,
        },
      ]);

      const expectedCell = trigger.startsWith("\r")
        ? `"'${trigger}"`
        : `'${trigger}`;

      const [, row] = csv.split("\n");
      expect(row).toBe(
        `${expectedCell},Wine,${expectedCell},45.00,${expectedCell},,Item`,
      );
    },
  );
});
