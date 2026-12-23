import { expect, it } from "vitest";
import { pct, plural, usd } from "./windows";

it("formats plurals, percentages and dollars", () => {
  expect(plural(1, "wine")).toBe("1 wine");
  expect(plural(0, "wine")).toBe("0 wines");
  expect(pct(1, 4)).toBe(25);
  expect(pct(1, 0)).toBe(0);
  expect(usd.format(1250)).toBe("$1,250");
});
