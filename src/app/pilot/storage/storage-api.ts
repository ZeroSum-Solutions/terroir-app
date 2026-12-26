import { z } from "zod";

import {
  isStorageRefusal, matchesStorageResult, STORAGE_REFUSALS, STORAGE_VIEWS, storageResultSchema, type StorageQuery, type StorageRead, type StorageRequest,
  type StorageResult,
} from "@/domains/pilot/storage/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

const API = "/api/pilot/storage";
/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;

/**
 * `code` is one of the port's, one that People, Safety or Media names, or one of these.
 *   not_ready  the part is not connected yet.
 *   refused    an answer without a code: nothing was saved.
 *   unknown    it may have been saved. The same request, with its key, can be sent again without doing it twice.
 */
export type Refused = { ok: false; code: string; words: string };
export type Sent<T> = { ok: true; value: T } | Refused;

export const UNKNOWN: Refused = {
  ok: false, code: "unknown",
  words: "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.",
};
const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
const refusalSchema = z.object({ code: z.string(), message: z.string().min(1) });
const readAnswerSchema = z.strictObject({ version: z.literal(1), accountId: z.string(), tenantId: z.string(), view: z.string(), body: z.unknown() });

async function refusedWith(response: Response): Promise<Refused> {
  const { code, message } = refusalSchema.safeParse(await response.json().catch(() => null)).data ?? {};
  if (code === "not_ready") return { ok: false, code, words: "This part of Terroir is not ready yet." };
  // Whoever answers it, and with or without a code, this one means that nobody is signed in.
  if (response.status === 401) return { ok: false, code: "SETUP_AUTH_REQUIRED", words: STORAGE_REFUSALS.SETUP_AUTH_REQUIRED.message };
  // The hourly limit of the Safety lane is a refusal like any other. Too many requests without such a code can come from in front of the server.
  const limit = message && code && /^(PEOPLE|SAFETY|MEDIA)_/.test(code);
  if (response.status === 408 || (response.status === 429 && !limit) || response.status >= 500) return UNKNOWN;
  if (code && message) return { ok: false, code, words: isStorageRefusal(code) ? STORAGE_REFUSALS[code].message : message };
  return { ok: false, code: "refused", words: "Terroir didn’t accept this, so nothing was saved. Reload the page and try again." };
}

/** Never throws. An answer that doesn't prove the request was carried out counts as unknown. */
export async function sendStorage(request: StorageRequest): Promise<Sent<StorageResult>> {
  try {
    const response = await fetch(API, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    if (!response.ok) return await refusedWith(response);
    const result = storageResultSchema.safeParse(await response.json());
    return result.success && matchesStorageResult(request, result.data) ? { ok: true, value: result.data } : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

/** Never throws, except for the caller's own stop. An answer for another account or cellar is never shown. */
export async function readStorage<Q extends StorageQuery>(query: Q, accountId: string, signal: AbortSignal): Promise<Sent<StorageRead<Q["view"]>>> {
  try {
    const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const response = await readFetch(`${API}?${new URLSearchParams(given)}`, { cache: "no-store", signal });
    if (!response.ok) {
      const refused = await refusedWith(response);
      return refused.code === "unknown" || refused.code === "refused" ? NOT_READ : refused;
    }
    const answer = readAnswerSchema.parse(await response.json());
    if (answer.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED, words: "Someone else is signed in on this device now." };
    if (answer.view !== query.view || answer.tenantId !== query.tenantId) return NOT_READ;
    return { ok: true, value: STORAGE_VIEWS[query.view].parse(answer.body) as StorageRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}
