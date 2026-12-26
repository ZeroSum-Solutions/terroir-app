import { z } from "zod";

import {
  isStorageRefusal, STORAGE_REFUSALS, STORAGE_VIEWS, type StorageQuery, type StorageRead,
} from "@/domains/pilot/storage/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

const API = "/api/pilot/storage";
/**
 * `code` is one of the port's, one that People, Safety or Media names, or one of these.
 *   not_ready  the part is not connected yet.
 *   unknown    no clear answer.
 */
export type Refused = { ok: false; code: string; words: string };
export type Sent<T> = { ok: true; value: T } | Refused;

const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
const refusalSchema = z.object({ code: z.string(), message: z.string().min(1) });
const readAnswerSchema = z.strictObject({ version: z.literal(1), accountId: z.string(), tenantId: z.string(), view: z.string(), body: z.unknown() });

async function refusedWith(response: Response): Promise<Refused> {
  const { code, message } = refusalSchema.safeParse(await response.json().catch(() => null)).data ?? {};
  if (code === "not_ready") return { ok: false, code, words: "This part of Terroir is not ready yet." };
  // Whoever answers it, and with or without a code, this one means that nobody is signed in.
  if (response.status === 401) return { ok: false, code: "SETUP_AUTH_REQUIRED", words: STORAGE_REFUSALS.SETUP_AUTH_REQUIRED.message };
  if (!code || !message || response.status === 408 || response.status === 429 || response.status >= 500) return NOT_READ;
  return { ok: false, code, words: isStorageRefusal(code) ? STORAGE_REFUSALS[code].message : message };
}

/** Never throws, except for the caller's own stop. An answer for another account or cellar is never shown. */
export async function readStorage<Q extends StorageQuery>(query: Q, accountId: string, signal: AbortSignal): Promise<Sent<StorageRead<Q["view"]>>> {
  try {
    const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const response = await readFetch(`${API}?${new URLSearchParams(given)}`, { cache: "no-store", signal });
    if (!response.ok) return await refusedWith(response);
    const answer = readAnswerSchema.parse(await response.json());
    if (answer.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED, words: "Someone else is signed in on this device now." };
    if (answer.view !== query.view || answer.tenantId !== query.tenantId) return NOT_READ;
    return { ok: true, value: STORAGE_VIEWS[query.view].parse(answer.body) as StorageRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}
