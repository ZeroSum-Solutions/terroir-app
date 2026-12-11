import { describe, expect, it, vi } from "vitest";
import { clearPreference, defaultPreference, parsePreference, PERSONA_MODES, PERSONA_STORAGE_KEY, readPreference, savePreference, startSurface } from "./preferences";

function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}

describe("presentation preferences", () => {
  it("accepts each starting mode but does not return permission or tenant claims", () => {
    for (const mode of PERSONA_MODES) {
      const preference = parsePreference(defaultPreference(mode));
      expect(preference?.mode).toBe(mode);
      expect(Object.keys(preference!)).not.toContain("capabilities");
      expect(Object.keys(preference!)).not.toContain("tenantId");
    }
  });

  it("rejects mismatched goals, old versions, unknown modes and cross-mode roles", () => {
    expect(parsePreference({ ...defaultPreference("service"), goal: "pairing" })).toBeNull();
    expect(parsePreference({ ...defaultPreference("collector"), version: 0 })).toBeNull();
    expect(parsePreference({ ...defaultPreference("collector"), serviceRole: "owner" })).toBeNull();
    expect(parsePreference({ version: 1, mode: "__proto__", goal: "find" })).toBeNull();
    expect(parsePreference({ ...defaultPreference("service"), serviceRole: "admin" })).toBeNull();
  });

  it("refuses private data and privilege claims instead of persisting an arbitrary object", () => {
    for (const extra of [{ tenantId: "private" }, { wineIds: ["private"] }, { capabilities: ["stock.write"] }]) {
      expect(parsePreference({ ...defaultPreference("service"), ...extra })).toBeNull();
    }
  });

  it("round-trips only the stable presentation envelope and supports restarting", () => {
    const target = storage();
    expect(savePreference(target, defaultPreference("collector"))).toBe(true);
    expect(JSON.parse(target.getItem(PERSONA_STORAGE_KEY)!)).toEqual({ version: 1, mode: "collector", goal: "browse" });
    expect(readPreference(target)).toEqual(defaultPreference("collector"));
    expect(clearPreference(target)).toBe(true);
    expect(readPreference(target)).toBeNull();
  });

  it("fails gently for corrupt or browser-blocked storage", () => {
    const corrupt = storage();
    corrupt.setItem(PERSONA_STORAGE_KEY, "{broken");
    expect(readPreference(corrupt)).toBeNull();
    const blocked = { getItem: vi.fn(() => { throw new Error("denied"); }), setItem: vi.fn(() => { throw new Error("denied"); }), removeItem: vi.fn(() => { throw new Error("denied"); }) };
    expect(readPreference(blocked)).toBeNull();
    expect(savePreference(blocked, defaultPreference("service"))).toBe(false);
    expect(clearPreference(blocked)).toBe(false);
  });

  it("routes interests to local views without treating a service role as authority", () => {
    expect(startSurface({ ...defaultPreference("collector"), goal: "cellar" })).toBe("cellar");
    expect(startSurface({ ...defaultPreference("collector"), goal: "compare" })).toBe("comparison");
    expect(startSurface({ ...defaultPreference("discovery"), goal: "pairing" })).toBe("pairing");
    expect(startSurface({ ...defaultPreference("discovery"), goal: "occasion" })).toBe("occasion");
    expect(startSurface({ ...defaultPreference("service"), serviceRole: "owner" })).toBe("venue");
    expect(startSurface({ ...defaultPreference("service"), serviceRole: "server" })).toBe("venue");
  });
});
