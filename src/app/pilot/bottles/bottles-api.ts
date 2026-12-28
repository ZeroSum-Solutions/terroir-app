import { z } from "zod";

import { BOTTLES_REFUSALS, bottlesViewAnswerSchema, isBottlesRefusal, type BottlesQuery, type BottlesRead, type BottlesRefusalCode } from "@/domains/pilot/bottles/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

const BOTTLES_API = "/api/pilot/bottles";
/** `unknown`: no answer, or one that this page can't read. */
export type Refused = { ok: false; code: BottlesRefusalCode | "not_ready" | "unknown"; words: string };
export type Sent<T> = { ok: true; value: T } | Refused;

const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
const SOMEONE_ELSE: Refused = { ok: false, code: ACCOUNT_CHANGED, words: "Someone else is signed in on this device now." };
/** The refusals that say something about a read. The others speak of saving, so for a read they are a failure to load. */
const ABOUT_READS: ReadonlySet<string> = new Set<BottlesRefusalCode>(["SETUP_AUTH_REQUIRED", "BOTTLES_NOT_FOUND"]);

/** The shared check of who is signed in answers 401 with words only. */
const codeOf = (status: number, body: unknown) => z.object({ code: z.string() }).safeParse(body).data?.code ?? (status === 401 ? "SETUP_AUTH_REQUIRED" : "");

function readRefused(status: number, body: unknown): Refused {
  const code = codeOf(status, body);
  if (code === ACCOUNT_CHANGED) return SOMEONE_ELSE;
  // The place to go on from is no good any more, so the same again can't help, and the next try starts at the first page.
  if (code === "BOTTLES_REQUEST_INVALID") return { ok: false, code, words: "We couldn’t load this. Try again to start from the first line." };
  if (code === "not_ready") return { ok: false, code, words: "This part of Terroir is not ready yet." };
  if (code === "SETUP_ACTOR_DISABLED") return { ok: false, code, words: "This account is turned off, so we can’t show its bottles." };
  return isBottlesRefusal(code) && ABOUT_READS.has(code) ? { ok: false, code, words: BOTTLES_REFUSALS[code].message } : NOT_READ;
}

/** Never throws, except for the caller's own stop. An answer made for another account or about another bottle is never shown. */
export async function readBottles<Q extends BottlesQuery>(query: Q, accountId: string, signal: AbortSignal): Promise<Sent<BottlesRead<Q["view"]>>> {
  try {
    const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const response = await readFetch(`${BOTTLES_API}?${new URLSearchParams(given)}`, { cache: "no-store", signal });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) return readRefused(response.status, payload);
    const answer = bottlesViewAnswerSchema(query.view).safeParse(payload);
    if (!answer.success) return NOT_READ;
    if (answer.data.accountId !== accountId) return SOMEONE_ELSE;
    if (query.view === "bottle" && (answer.data.body as BottlesRead<"bottle">).bottle.bottleId !== query.id) return NOT_READ;
    return { ok: true, value: answer.data.body as BottlesRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}
