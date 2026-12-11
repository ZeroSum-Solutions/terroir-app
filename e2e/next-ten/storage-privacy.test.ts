import { describe, expect, it } from "vitest";
import { privateFree, safeReceivingStorage } from "./storage-privacy";
const id = "00000000-0000-4000-8000-000000000001";
const scope = { actorUserId: id, businessId: id, venueId: id };
const key = `terroir:receiving:private-record:v1:${id}:${id}:${id}`;
const pointer = { version: 1, scope, id, revision: 2, state: "prepared" };
describe("browser persistence private-data admission", () => {
  it("inspects escaped canonical JSON and multiple string layers, arrays and alternate spellings", () => {
    const money = { cost: { costMinor: "12345", currency: "USD", basis: "per_package" } };
    for (const value of [money, { canonicalRequest: JSON.stringify(money) }, [JSON.stringify(JSON.stringify(money))], { nested: { amount_minor: "0" } }, { cost: null }, { costCurrency: "USD" }]) expect(privateFree(value)).toBe(false);
    expect(privateFree({ canonicalRequest: '{"cost\\u004dinor":"10"}' })).toBe(false);
    expect(privateFree({ costRecord: { id, revision: 1 } })).toBe(true);
    expect(privateFree({ costRecord: { id, revision: 1, costMinor: "0" } })).toBe(false);
  });
  it("allows only the exact current-scope pointer and known cost-free profiles", () => {
    expect(safeReceivingStorage([{ key, raw: JSON.stringify(pointer) }, { key: "terroir-theme", raw: "dark" }], scope)).toBe(true);
    for (const value of [{ ...pointer, cost: null }, { ...pointer, canonicalRequest: JSON.stringify({ cost: null }) }, { ...pointer, scope: { ...scope, businessId: "foreign" } }]) expect(safeReceivingStorage([{ key, raw: JSON.stringify(value) }], scope)).toBe(false);
    expect(safeReceivingStorage([{ key: "unreviewed", raw: "{}" }], scope)).toBe(false);
    expect(safeReceivingStorage([{ key, raw: "broken" }], scope)).toBe(false);
  });
  it("fails closed on oversized or deeply encoded data", () => {
    expect(privateFree("x".repeat(1048577))).toBe(false);
    let value: unknown = { allowed: true }; for (let n = 0; n < 22; n++) value = [value];
    expect(privateFree(value)).toBe(false);
  });
});
