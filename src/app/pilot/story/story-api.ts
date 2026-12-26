import { z } from "zod";

import { isStoryRefusal, STORY_REFUSALS, STORY_VIEWS, type StoryQuery, type StoryRead, type StoryRefusalCode } from "@/domains/pilot/story/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

export const STORY_API = "/api/pilot/story";

/** `unknown`: no clear answer came. */
export type Refused = { ok: false; code: StoryRefusalCode | typeof AGE_NEEDED | "not_ready" | "unknown"; words: string };
export type Got<T> = { ok: true; value: T } | Refused;

const NOT_READ: Refused = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
const refusalSchema = z.object({ code: z.string() });
const answerSchema = z.strictObject({ version: z.literal(1), accountId: z.string().nullable(), view: z.string(), body: z.unknown() });

/** The port's words for these two are about something that wasn't saved. A read saves nothing. */
const READ_WORDS: Partial<Record<StoryRefusalCode, string>> = { PEOPLE_AGE_NEEDED: "Confirm your age to see this.", SETUP_ACTOR_DISABLED: "This account is turned off." };

function refusedWith(body: unknown): Refused {
  const code = refusalSchema.safeParse(body).data?.code ?? "";
  if (isStoryRefusal(code)) return { ok: false, code, words: READ_WORDS[code] ?? STORY_REFUSALS[code].message };
  if (code === "not_ready") return { ok: false, code, words: "This part of Terroir is not ready yet." };
  if (code === AGE_NEEDED) return { ok: false, code, words: "Terroir needs to know your age first." };
  return NOT_READ;
}

export function storyQueryUrl(query: StoryQuery): string {
  const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return `${STORY_API}?${new URLSearchParams(given)}`;
}

/** Never throws, except for the caller's own stop. `accountId` is whose page it is, null for a visitor's: an answer made for anyone else is never shown. */
export async function readStory<Q extends StoryQuery>(query: Q, accountId: string | null, signal: AbortSignal): Promise<Got<StoryRead<Q["view"]>>> {
  try {
    const response = await readFetch(storyQueryUrl(query), { cache: "no-store", signal });
    if (!response.ok) return refusedWith(await response.json().catch(() => null));
    const answer = answerSchema.parse(await response.json());
    if (answer.accountId !== accountId) return { ok: false, code: ACCOUNT_CHANGED, words: "Someone else is signed in on this device now." };
    if (answer.view !== query.view) return NOT_READ;
    return { ok: true, value: STORY_VIEWS[query.view].parse(answer.body) as StoryRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}
