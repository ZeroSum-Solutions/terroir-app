import { describe, expect, it } from "vitest";
import { WINES } from "./fixtures";
import { wineStyleOf } from "./wine-style";

describe("wineStyleOf", () => {
  it("gives every sample wine its colour family", () => {
    const byName = Object.fromEntries(Object.values(WINES).map((wine) => [`${wine.wineName} ${wine.vintageYear ?? "NV"}`, wineStyleOf(wine.wineId)]));
    expect(byName).toEqual({
      "Coastal Chardonnay 2022": "white",
      "Hillside Pinot Noir 2021": "red",
      "Reserve Brut NV": "sparkling",
      "Granite Syrah 2019": "red",
      "Old Vine Grenache 2020": "red",
      "Dry Riesling 2023": "white",
      "Harbour Rosé 2023": "rose",
      "Gravel Bench Cabernet 2018": "red",
    });
  });

  it("knows no style for an unknown or missing wine", () => {
    expect(wineStyleOf("not-a-wine")).toBeNull();
    expect(wineStyleOf(null)).toBeNull();
    expect(wineStyleOf(undefined)).toBeNull();
  });
});
