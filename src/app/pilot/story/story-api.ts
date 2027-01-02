import { z } from "zod";

import {
  isStoryRefusal, matchesStoryResult, STORY_REFUSALS, STORY_VIEWS, storyResultSchema, type StoryQuery, type StoryRead, type StoryRefusalCode, type StoryRequest, type StoryResult,
} from "@/domains/pilot/story/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

export const STORY_API = "/api/pilot/story";
/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;

/** `unknown`: no clear answer came. */
export type Refused = { ok: false; code: StoryRefusalCode | typeof AGE_NEEDED | "not_ready" | "unknown"; words: string };
export type Got<T> = { ok: true; value: T } | Refused;

const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
/** The shared reader answers an ended session with 401 and no code. What was read for that person must go, as after the code. */
const SIGNED_OUT: Refused = { ok: false, code: "SETUP_AUTH_REQUIRED", words: STORY_REFUSALS.SETUP_AUTH_REQUIRED.message };
const UNKNOWN: Refused = { ok: false, code: "unknown", words: "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and try again." };
const refusalSchema = z.object({ code: z.string() });
const answerSchema = z.strictObject({ version: z.literal(1), accountId: z.string().nullable(), view: z.string(), body: z.unknown() });

/** The port's words for these two are about something that wasn't saved. A read saves nothing. */
const READ_WORDS: Partial<Record<StoryRefusalCode, string>> = { PEOPLE_AGE_NEEDED: "Confirm your age to see this.", SETUP_ACTOR_DISABLED: "This account is turned off." };

function refusedWith(body: unknown, otherwise: Refused): Refused {
  const code = refusalSchema.safeParse(body).data?.code ?? "";
  if (isStoryRefusal(code)) return { ok: false, code, words: (otherwise === NOT_READ ? READ_WORDS[code] : undefined) ?? STORY_REFUSALS[code].message };
  if (code === "not_ready") return { ok: false, code, words: "This part of Terroir is not ready yet." };
  if (code === AGE_NEEDED) return { ok: false, code, words: "Terroir needs to know your age first. Reload the page to answer." };
  return otherwise;
}

export function storyQueryUrl(query: StoryQuery): string {
  const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return `${STORY_API}?${new URLSearchParams(given)}`;
}

/** Commands still on their way since the reader left the last page. */
let farewell: Promise<unknown> | null = null;
const FAREWELL_LIMIT_MS = 2_000;
/** The next reads go after this command, but don't wait long. Otherwise the list a person goes back to could show how things were before it. */
export function readAfter(command: Promise<unknown>): void {
  const own = Promise.all([farewell, Promise.race([command, new Promise((done) => setTimeout(done, FAREWELL_LIMIT_MS))])]).finally(() => { if (farewell === own) farewell = null; });
  farewell = own;
}

/** Never throws, except for the caller's own stop. `accountId` is whose page it is, null for a visitor's: an answer made for anyone else is never shown. */
export async function readStory<Q extends StoryQuery>(query: Q, accountId: string | null, signal: AbortSignal): Promise<Got<StoryRead<Q["view"]>>> {
  try {
    await farewell;
    const response = await readFetch(storyQueryUrl(query), { cache: "no-store", signal });
    if (!response.ok) return refusedWith(await response.json().catch(() => null), response.status === 401 ? SIGNED_OUT : NOT_READ);
    const answer = answerSchema.parse(await response.json());
    if (answer.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED, words: "Someone else is signed in on this device now." };
    if (answer.view !== query.view) return NOT_READ;
    return { ok: true, value: STORY_VIEWS[query.view].parse(answer.body) as StoryRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}

/** Never throws. An answer that doesn't prove the request was carried out counts as unknown. */
export async function sendStory(request: StoryRequest): Promise<Got<StoryResult>> {
  try {
    const response = await fetch(STORY_API, {
      // Also when the page is closed meanwhile.
      keepalive: true, method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    if (!response.ok) return refusedWith(await response.json().catch(() => null), UNKNOWN);
    const result = storyResultSchema.safeParse(await response.json());
    return result.success && matchesStoryResult(request, result.data) ? { ok: true, value: result.data } : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}
