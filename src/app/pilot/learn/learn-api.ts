import { z } from "zod";

import {
  isLearnRefusal, LEARN_REFUSALS, LEARN_VIEWS, type LearnQuery, type LearnRead, type LearnRefusalCode,
} from "@/domains/pilot/learn/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

export const LEARN_API = "/api/pilot/learn";

/** `unknown`: no clear answer, which may pass by itself. */
export type LearnProblem = { ok: false; code: LearnRefusalCode | typeof AGE_NEEDED | "not_ready" | "unknown"; words: string };
/** `accountId`: who the server made the answer for, null for a visitor. */
export type LearnPage<Q extends LearnQuery> = { ok: true; accountId: string | null; body: LearnRead<Q["view"]> };

const NOT_READ: LearnProblem = { ok: false, code: "unknown", words: "We couldn’t load this. Check the connection, then try again." };
const NOTHING_SAVED = " Nothing was saved.";
/** A read saves nothing, so the route answers these in other words than the port's. */
const REWORDED_FOR_READS: readonly string[] = ["PEOPLE_AGE_NEEDED", "SETUP_ACTOR_DISABLED"] satisfies LearnRefusalCode[];
const refusalSchema = z.object({ code: z.string().optional(), message: z.string().optional() });
const answerSchema = z.strictObject({ version: z.literal(1), accountId: z.string().nullable(), view: z.string(), body: z.unknown() });

/** Why a read was refused. The shared session check answers 401 with words and no code. */
async function problemOf(response: Response): Promise<LearnProblem> {
  const answer = refusalSchema.safeParse(await response.json().catch(() => null)).data;
  const { code, message } = { message: answer?.message, code: answer?.code ?? (response.status === 401 ? "SETUP_AUTH_REQUIRED" : "") };
  if (isLearnRefusal(code)) return { ok: false, code, words: (REWORDED_FOR_READS.includes(code) && message) || LEARN_REFUSALS[code].message.replace(NOTHING_SAVED, "") };
  if (code === "not_ready") return { ok: false, code, words: "This part of Terroir is not ready yet." };
  if (code === AGE_NEEDED) return { ok: false, code, words: message ?? "Confirm your age to see this." };
  return NOT_READ;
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
    if (!response.ok) return await problemOf(response);
    const answer = answerSchema.parse(await response.json());
    if (answer.view !== query.view) return NOT_READ;
    return { ok: true, accountId: answer.accountId, body: LEARN_VIEWS[query.view].parse(answer.body) as LearnRead<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}
