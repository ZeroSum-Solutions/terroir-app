import type { SupabaseClient } from "@supabase/supabase-js";

/** Finds a row of one business in what the other one was given. */
export type Fingerprint = { ids: ReadonlySet<string>; marker: string };
export const fingerprint = (ids: readonly string[], marker: string): Fingerprint =>
  ({ ids: new Set(ids.map((id) => id.toLowerCase())), marker: marker.toLowerCase() });

const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Where `answer` carries an id or a name of the other business, keys and ids inside longer text included. Stops at `limit`. */
export function foreignPaths(answer: unknown, other: Fingerprint, limit = 5): string[] {
  const found: string[] = [];
  const foreign = (text: string) => {
    const lower = text.toLowerCase();
    return lower.includes(other.marker) || (lower.match(UUIDS) ?? []).some((id) => other.ids.has(id));
  };
  const walk = (value: unknown, path: string) => {
    if (found.length >= limit) return;
    if (typeof value === "string") { if (foreign(value)) found.push(path); return; }
    if (value === null || typeof value !== "object") return;
    if (value instanceof Map || value instanceof Set) { walk([...value], path); return; }
    for (const [key, child] of Object.entries(value)) {
      if (!Array.isArray(value) && foreign(key)) found.push(`${path}.{key}`);
      walk(child, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`);
    }
  };
  walk(answer, "answer");
  return found;
}

/** What the screens read, each with the column that names the business. */
export const PROBES = [
  "physical_bottles", "physical_stock_events", "receipts", "receipt_lines", "pilot_pos_observations", "pilot_pos_links", "pilot_receipt_history", "pilot_stock_bottles",
] as const;

/**
 * Asks each table for the other business's rows directly, as this person. The
 * same question about their own business must return a row, so a table the
 * person cannot read at all is never taken for a closed door.
 */
export async function probeOtherTenant(client: SupabaseClient, own: string, other: string): Promise<{ probes: number; found: string[] }> {
  const found: string[] = [];
  for (const table of PROBES) {
    const ask = async (tenantId: string) => {
      const { data, error } = await client.from(table).select("owner_tenant_id").eq("owner_tenant_id", tenantId).limit(1);
      if (error || !Array.isArray(data)) throw new Error(`the direct read of ${table} could not run`);
      return data.length;
    };
    if (await ask(own) === 0) throw new Error(`the direct read of ${table} shows none of the person's own rows, so it proves nothing`);
    if (await ask(other) > 0) found.push(`${table}, read directly`);
  }
  return { probes: PROBES.length, found };
}
