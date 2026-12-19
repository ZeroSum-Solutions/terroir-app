import { describe, expect, it } from "vitest";

import { evidenceRefSchema } from "./contract";

const ref = (asOf: string) => ({ kind: "stock_lot", id: "lot-1", label: "Synthetic lot", asOf });

describe("evidenceRefSchema asOf", () => {
  it("keeps the 64-character ceiling, even for a valid datetime with long fractional seconds", () => {
    const at64 = `2026-06-01T10:00:00.${"1".repeat(43)}Z`;
    const at65 = `2026-06-01T10:00:00.${"1".repeat(44)}Z`;
    expect(at64).toHaveLength(64);
    expect(evidenceRefSchema.safeParse(ref(at64)).success).toBe(true);
    expect(evidenceRefSchema.safeParse(ref(at65)).success).toBe(false);
    expect(evidenceRefSchema.safeParse(ref(`2026-06-01T10:00:00.${"9".repeat(400)}+02:00`)).success).toBe(false);
  });

  it("still takes an ordinary timestamp with an offset and refuses a non-datetime", () => {
    expect(evidenceRefSchema.safeParse(ref("2026-06-01T10:00:00.000Z")).success).toBe(true);
    expect(evidenceRefSchema.safeParse(ref("2026-06-01T12:00:00+02:00")).success).toBe(true);
    expect(evidenceRefSchema.safeParse(ref("June 1st")).success).toBe(false);
  });
});
