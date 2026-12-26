import { z } from "zod";

import { isProducerRefusal, producerViewAnswerSchema, type ProducerQuery, type ProducerRead, type ProducerRefusalCode } from "@/domains/pilot/producers/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

export const PRODUCERS_API = "/api/pilot/producers";

/** `unknown`: no answer, or one that this page can't read, so it can be tried again. `refused`: not carried out, for no reason we know. */
export type Refused = { ok: false; code: ProducerRefusalCode | typeof AGE_NEEDED | "not_ready" | "refused" | "unknown"; words: string };
/** `accountId` is the signed-in account the answer was made for, and null when it is the same for everyone. */
export type Answered<T> = { ok: true; accountId: string | null; value: T } | Refused;

const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
const refusalSchema = z.object({ code: z.string(), message: z.string().min(1) });

function refusedWith(body: unknown): Refused | null {
  const { data } = refusalSchema.safeParse(body);
  // The route's own words.
  return data && (isProducerRefusal(data.code) || data.code === AGE_NEEDED || data.code === "not_ready") ? { ok: false, code: data.code, words: data.message } : null;
}

/** A read as the route takes it: `view`, then what that view asks for. */
export function producerQueryUrl(query: ProducerQuery): string {
  const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return `${PRODUCERS_API}?${new URLSearchParams(given)}`;
}

/** Never throws, except for the caller's own stop. */
export async function readProducers<Q extends ProducerQuery>(query: Q, signal: AbortSignal): Promise<Answered<ProducerRead<Q["view"]>>> {
  try {
    const response = await readFetch(producerQueryUrl(query), { cache: "no-store", signal });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) return refusedWith(payload) ?? NOT_READ;
    const { accountId, body } = producerViewAnswerSchema(query.view).parse(payload);
    return { ok: true, accountId, value: body as ProducerRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}
