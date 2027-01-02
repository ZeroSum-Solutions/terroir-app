import { z } from "zod";

import {
  INBOX_REFUSALS, INBOX_VIEWS, inboxResultSchema, isInboxRefusal, matchesInboxResult, type InboxCommand, type InboxQuery, type InboxRead,
  type InboxRefusalCode, type InboxRequest, type InboxResult,
} from "@/domains/pilot/inbox/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

import { endingsNow, keepAgain } from "./signed-in";

const INBOX_API = "/api/pilot/inbox";
/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;
/** When to ask again after no answer, where no list is read over and over. */
export const ASK_AGAIN_MS = 5_000;

/** `unknown`: it may have been done. The same request, with its key, can be sent again without doing it twice. */
export type Refused = { ok: false; code: InboxRefusalCode | "not_ready" | "refused" | "unknown"; words: string };
export type Sent<T> = { ok: true; value: T } | Refused;
export type ResultOf<C extends InboxCommand> = Extract<InboxResult, { kind: C["kind"] }>;

const UNKNOWN: Refused = {
  ok: false, code: "unknown", words: "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and try again. Nothing is done twice.",
};
const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
/** A refusal that stands in place of the page stays when the next read gets no answer: that says nothing against it. */
export const stillRefused = (said: Refused | null, next: Refused | null): boolean => said !== null && said.code !== "unknown" && next?.code === "unknown";
const refusalSchema = z.object({ code: z.string() });

function refusedWith(status: number, body: unknown): Refused {
  const code = refusalSchema.safeParse(body).data?.code ?? "";
  if (isInboxRefusal(code)) return { ok: false, code, words: INBOX_REFUSALS[code].message };
  if (code === "not_ready") return { ok: false, code, words: "This part of Terroir is not ready yet." };
  // Without a word of ours it may come from something in front of the server, after the server has done its part.
  if ([401, 408, 429].includes(status) || status >= 500) return UNKNOWN;
  return { ok: false, code: "refused", words: "Terroir didn’t accept this, so nothing was saved. Reload the page and try again." };
}

/** Never throws. An answer that doesn't prove the request was carried out counts as unknown. */
export async function sendInbox<C extends InboxCommand>(request: InboxRequest & { command: C }): Promise<Sent<ResultOf<C>>> {
  try {
    const response = await fetch(INBOX_API, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    if (!response.ok) return refusedWith(response.status, await response.json().catch(() => null));
    const result = inboxResultSchema.safeParse(await response.json());
    return result.success && matchesInboxResult(request, result.data) ? { ok: true, value: result.data as ResultOf<C> } : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

/** Never throws, except for the caller's own stop. An answer made for another account is never shown. */
export async function readInbox<Q extends InboxQuery>(query: Q, accountId: string, signal: AbortSignal): Promise<Sent<InboxRead<Q["view"]>>> {
  try {
    const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const after = endingsNow();
    const response = await readFetch(`${INBOX_API}?${new URLSearchParams(given)}`, { cache: "no-store", signal });
    if (!response.ok) {
      const refused = refusedWith(response.status, await response.json().catch(() => null));
      // Only what people wrote to a producer's page is kept from somebody who is suspended, and the shared words say that they can still read.
      if (refused.code === "SAFETY_SUSPENDED") return { ...refused, words: "Your account is suspended, so you can’t read or answer what people write to a producer now." };
      // The shared words are also for what was sent. A read changes nothing, so it doesn't speak of that.
      return refused.code === "unknown" || refused.code === "refused" ? NOT_READ : { ...refused, words: refused.words.replace(/ Nothing was \w+\./, "") };
    }
    const answer = INBOX_VIEWS[query.view].parse(await response.json()) as InboxRead<Q["view"]>;
    if (answer.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED, words: "Someone else is signed in on this device now." };
    keepAgain(after);
    return { ok: true, value: answer };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}
