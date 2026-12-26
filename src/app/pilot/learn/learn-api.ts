import { z } from "zod";

import {
  isLearnRefusal, learnResultSchema, LEARN_REFUSALS, LEARN_VIEWS, matchesLearnResult, type LearnQuery, type LearnRead, type LearnRefusalCode, type LearnRequest, type LearnResult,
} from "@/domains/pilot/learn/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

export const LEARN_API = "/api/pilot/learn";
/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;

/** `unknown`: no clear answer, which may pass by itself. Something sent may have been saved then. */
export type LearnProblem = { ok: false; code: LearnRefusalCode | typeof AGE_NEEDED | "not_ready" | "refused" | "unknown"; words: string };
/** `accountId`: who the server made the answer for, null for a visitor. */
export type LearnPage<Q extends LearnQuery> = { ok: true; accountId: string | null; body: LearnRead<Q["view"]> };

const NOT_READ: LearnProblem = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
const UNKNOWN: LearnProblem = {
  ok: false, code: "unknown", words: "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.",
};
/** For a new lesson, which has no version yet to compare with. */
const UNKNOWN_NEW: LearnProblem = {
  ok: false, code: "unknown", words: "We didn’t get a clear answer, so we don’t know if this was published. Check the connection and send it again as it is. If you change it first, it may be published twice.",
};
const REFUSED: LearnProblem = { ok: false, code: "refused", words: "Terroir didn’t accept this, so nothing was saved. Reload the page and try again." };
const NOTHING_SAVED = " Nothing was saved.";
/** A read saves nothing, so the route answers these in other words than the port's. */
const REWORDED_FOR_READS: readonly string[] = ["PEOPLE_AGE_NEEDED", "SETUP_ACTOR_DISABLED"] satisfies LearnRefusalCode[];
const refusalSchema = z.object({ code: z.string().optional(), message: z.string().optional() });
const answerSchema = z.strictObject({ version: z.literal(1), accountId: z.string().nullable(), view: z.string(), body: z.unknown() });

/** Why it was refused. The shared session check answers 401 with words and no code. */
async function problemOf(response: Response, otherwise: LearnProblem, reading: boolean): Promise<LearnProblem> {
  const answer = refusalSchema.safeParse(await response.json().catch(() => null)).data;
  const { code, message } = { message: answer?.message, code: answer?.code ?? (response.status === 401 ? "SETUP_AUTH_REQUIRED" : "") };
  if (isLearnRefusal(code)) return { ok: false, code, words: !reading ? LEARN_REFUSALS[code].message : (REWORDED_FOR_READS.includes(code) && message) || LEARN_REFUSALS[code].message.replace(NOTHING_SAVED, "") };
  if (code === "not_ready") return { ok: false, code, words: "This part of Terroir is not ready yet." };
  if (code === AGE_NEEDED) return { ok: false, code, words: message ?? "Confirm your age to see this." };
  return otherwise;
}

/** The address of a read: `view`, then what that view asks for. */
export function learnUrl(query: LearnQuery): string {
  const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return `${LEARN_API}?${new URLSearchParams(given)}`;
}

/** Never throws, except for the caller's own stop. */
export async function readLearn<Q extends LearnQuery>(query: Q, signal: AbortSignal): Promise<LearnPage<Q> | LearnProblem> {
  try {
    const response = await readFetch(learnUrl(query), { cache: "no-store", signal });
    if (!response.ok) return await problemOf(response, NOT_READ, true);
    const answer = answerSchema.parse(await response.json());
    if (answer.view !== query.view) return NOT_READ;
    return { ok: true, accountId: answer.accountId, body: LEARN_VIEWS[query.view].parse(answer.body) as LearnRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}

/** The lesson of an earlier send can be gone by the time its answer comes, and what was typed here can be the last of its words. */
const PUBLISHED_BEFORE = "This was published before, and it was removed or hidden since. Nothing new was published. What you typed is still here.";
/** For the answer to something that was sent before: whether its lesson is still there. */
export async function stillThere(result: LearnResult): Promise<LearnProblem | null> {
  const now = await readLearn({ view: "lesson", id: result.lessonId }, AbortSignal.timeout(SEND_LIMIT_MS)).catch(() => null);
  if (now === null || now.ok || now.code !== "LEARN_NOT_FOUND") return null;
  // One that is only hidden can come back, next to the new one that the next press makes.
  return { ok: false, code: "LEARN_LESSON_CHANGED", words: result.kind === "publish" ? `${PUBLISHED_BEFORE} If the first one is shown again later, publishing this now makes two.` : PUBLISHED_BEFORE };
}

/** Never throws. An answer that doesn't prove the request was carried out counts as unknown. */
export async function sendLearn(request: LearnRequest): Promise<{ ok: true; result: LearnResult } | LearnProblem> {
  const unclear = request.command.kind === "publish" ? UNKNOWN_NEW : UNKNOWN;
  try {
    const response = await fetch(LEARN_API, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    if (!response.ok) return await problemOf(response, [408, 429].includes(response.status) || response.status >= 500 ? unclear : REFUSED, false);
    const result = learnResultSchema.safeParse(await response.json());
    return result.success && matchesLearnResult(request, result.data) ? { ok: true, result: result.data } : unclear;
  } catch {
    return unclear;
  }
}
