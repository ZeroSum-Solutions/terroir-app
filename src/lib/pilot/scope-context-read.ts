import { z } from "zod";

/**
 * Paged reads for `resolvePilotScope`.
 *
 * The Data API returns at most `max_rows` (1,000, `supabase/config.toml`) rows
 * per request and drops the rest without an error, so the resolver never
 * decides on one unpaged response. Each page asks for fewer rows than that cap,
 * which makes a short page a reliable end marker: a page that came back exactly
 * full is followed by another request, and an empty page after it ends the read.
 * This assumes the server cap is at least `SCOPE_PAGE_SIZE`: a cap below it
 * would end the read early without an error. (The keyset reader in
 * `receiving-catalog.ts` stops only on an empty page instead; it can, because
 * its rows carry the cursor column. These rows do not, and the select list
 * stays as it was.) Offset pages are separate requests, not one snapshot.
 */

/** Rows asked for per request: below the 1,000-row cap, so a short page is the last one. */
export const SCOPE_PAGE_SIZE = 500;

/**
 * Most requests per relation. A read that is still full on the last allowed page
 * fails closed (503) instead of deciding on part of the list.
 */
export const SCOPE_MAX_PAGES = 20;

export type ScopePageResult = { data: unknown; error: { code?: string } | null };

/** `reason` is a PostgREST error code or a fixed literal: never ids or row data. */
export type ScopeRead<T> = { ok: true; rows: T[] } | { ok: false; reason: string };

/**
 * Reads every page of one relation. `page(from, to)` must build a fresh query
 * with a unique, stable `.order(...)` and `.range(from, to)` (both inclusive).
 */
export async function readAllPages<T>(
  page: (from: number, to: number) => PromiseLike<ScopePageResult>,
  schema: z.ZodType<T>,
): Promise<ScopeRead<T>> {
  const rows: T[] = [];
  for (let index = 0; index < SCOPE_MAX_PAGES; index += 1) {
    const from = index * SCOPE_PAGE_SIZE;
    const { data, error } = await page(from, from + SCOPE_PAGE_SIZE - 1);
    if (error) return { ok: false, reason: error.code ?? "shape" };
    const parsed = z.array(schema).safeParse(data);
    // More rows than asked for means the range was not applied: the page is not trustworthy.
    if (!parsed.success || parsed.data.length > SCOPE_PAGE_SIZE) return { ok: false, reason: "shape" };
    rows.push(...parsed.data);
    if (parsed.data.length < SCOPE_PAGE_SIZE) return { ok: true, rows };
  }
  return { ok: false, reason: "pages" };
}
