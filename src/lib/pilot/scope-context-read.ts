import { z } from "zod";

import { noteSharedFailure } from "@/lib/observability/shared-failure";

/**
 * Paged reads for `resolvePilotScope`.
 *
 * The Data API returns at most `max_rows` (1,000, `supabase/config.toml`) rows
 * per request and drops the rest without an error, so the resolver never
 * decides on one unpaged response. Each page asks for fewer rows than that cap,
 * which makes a short page the end marker: a page that came back exactly full is
 * followed by another request, and an empty page after it ends the read. A server
 * cap below `SCOPE_PAGE_SIZE` would make the first page short too, so the first
 * request of each read also asks for the exact count of matching rows, and a
 * read that ends with fewer rows than that count fails closed. (The keyset reader in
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

/** `count` is present only when the request asked for one (`{ count: "exact" }`). */
export type ScopePageResult = {
  data: unknown;
  error: { code?: string } | null;
  count?: number | null;
};

/**
 * `reason` is a PostgREST error code or a fixed literal: never ids or row data.
 * A read the database or its gateway refused also keeps the returned `error`, for
 * the failure record only; one without a code (an HTML 502, no connection) is
 * `read_failed`, never `shape`, which means rows that did not match.
 */
export type ScopeRead<T> = { ok: true; rows: T[] } | { ok: false; reason: string; error?: unknown };

/**
 * Reads every page of one relation. `page(from, to, countRows)` must build a fresh
 * query with a unique, stable `.order(...)` and `.range(from, to)` (both
 * inclusive), and ask for an exact count when `countRows` is true, which is the
 * first request only.
 */
export async function readAllPages<T>(
  page: (from: number, to: number, countRows: boolean) => PromiseLike<ScopePageResult>,
  schema: z.ZodType<T>,
): Promise<ScopeRead<T>> {
  const rows: T[] = [];
  let expected: number | null = null;
  for (let index = 0; index < SCOPE_MAX_PAGES; index += 1) {
    const from = index * SCOPE_PAGE_SIZE;
    const { data, error, count } = await page(from, from + SCOPE_PAGE_SIZE - 1, index === 0);
    if (error) return { ok: false, reason: error.code || "read_failed", error };
    if (index === 0 && count !== null && count !== undefined) {
      if (!Number.isSafeInteger(count) || count < 0) return { ok: false, reason: "shape" };
      expected = count;
    }
    const parsed = z.array(schema).safeParse(data);
    // More rows than asked for means the range was not applied: the page is not trustworthy.
    if (!parsed.success || parsed.data.length > SCOPE_PAGE_SIZE) return { ok: false, reason: "shape" };
    rows.push(...parsed.data);
    if (parsed.data.length < SCOPE_PAGE_SIZE) {
      // Fewer rows than the server counted: a page was cut short (a row cap below
      // the page size), or rows went away between requests. Either way, not all of it.
      if (expected !== null && rows.length < expected) return { ok: false, reason: "count" };
      return { ok: true, rows };
    }
  }
  return { ok: false, reason: "pages" };
}

/** Passes the first failed read on to the failure record, before the caller answers 503. */
export function noteFailedRead(...reads: ScopeRead<unknown>[]): void {
  const failed = reads.find((read) => !read.ok);
  if (!failed || failed.ok) return;
  if (failed.error) return noteSharedFailure(failed.error);
  if (failed.reason === "shape") return noteSharedFailure(null, "DATA_SHAPE_INVALID");
  noteSharedFailure(null, "SCOPE_READ_INCOMPLETE");
}
