import { describe, expect, it } from "vitest";
import { formatReceiptCost, parseReceiptCost } from "./cost";

describe("declared per-package decimal cost input", () => {
  it("keeps absent distinct from zero and handles each supported exponent exactly", () => {
    expect(parseReceiptCost("", "USD")).toBeNull();
    expect(parseReceiptCost("  ", "USD")).toBeNull();
    expect(parseReceiptCost("0", "USD")).toEqual({ costMinor: "0", currency: "USD", basis: "per_package" });
    expect(parseReceiptCost("0012.3", "USD")).toEqual({ costMinor: "1230", currency: "USD", basis: "per_package" });
    expect(parseReceiptCost("123", "JPY")?.costMinor).toBe("123");
    expect(parseReceiptCost("1.234", "KWD")?.costMinor).toBe("1234");
    for (const currency of ["EUR", "GBP", "CAD", "AUD"]) expect(parseReceiptCost("1.23", currency)?.costMinor).toBe("123");
    expect(formatReceiptCost(parseReceiptCost("0", "USD")!)).toBe("USD 0.00 per package");
    expect(formatReceiptCost(parseReceiptCost("1.234", "KWD")!)).toBe("KWD 1.234 per package");
  });
  it("accepts exact bigint maxima with no binary floating-point conversion and refuses overflow", () => {
    expect(parseReceiptCost("92233720368547758.07", "USD")?.costMinor).toBe("9223372036854775807");
    expect(parseReceiptCost("9223372036854775807", "JPY")?.costMinor).toBe("9223372036854775807");
    expect(parseReceiptCost("9223372036854775.807", "KWD")?.costMinor).toBe("9223372036854775807");
    for (const [amount, currency] of [["92233720368547758.08", "USD"], ["9223372036854775808", "JPY"], ["9223372036854775.808", "KWD"]]) expect(() => parseReceiptCost(amount, currency)).toThrow();
  });
  it("refuses unsupported currency, precision, negatives, exponent syntax and ambiguous separators", () => {
    for (const [amount, currency] of [["1.001", "USD"], ["1.0", "JPY"], ["1", "CHF"], ["1", "usd"], ["-1", "USD"], ["1e3", "USD"], ["1,000", "USD"], ["1,23", "EUR"], [".5", "USD"], ["1.", "USD"], ["+1", "USD"]]) expect(() => parseReceiptCost(amount, currency)).toThrow();
  });
});
