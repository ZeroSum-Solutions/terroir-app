// The scope check of the legacy live helper (./legacy-live.ts), pure so it is pinned
// offline (./legacy-live-session.test.ts): before a signed-in client is handed to a
// suite, the ids it reads must equal the ids its actor was granted, id for id. Equal
// counts with a different id are a mismatch.

export type LegacyScopeIds = { restaurantIds: string[]; businessIds: string[]; venueIds: string[] };

const sorted = (values: readonly string[]) => [...values].sort();

/** True when both lists hold the same ids, in any order. */
export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  const left = sorted(a);
  const right = sorted(b);
  return left.length === right.length && left.every((value, i) => value === right[i]);
}

const list = (values: readonly string[]) => `[${sorted(values).join(", ")}]`;

/**
 * Null when the client sees exactly its scope; otherwise the refusal, with the seen and
 * granted ids of every table that differs (the fixture's ids are synthetic).
 */
export function legacyScopeMismatch(actor: string, seen: LegacyScopeIds, granted: LegacyScopeIds): string | null {
  const tables = { restaurantIds: "restaurants", businessIds: "businesses", venueIds: "venues" } as const;
  const differing = (Object.keys(tables) as (keyof typeof tables)[])
    .filter((ids) => !sameIds(seen[ids], granted[ids]))
    .map((ids) => `${tables[ids]} seen ${list(seen[ids])}, granted ${list(granted[ids])}`);
  if (differing.length === 0) return null;
  return `REFUSING: the signed-in client for "${actor}" does not see exactly its scope (${differing.join("; ")}).`;
}
