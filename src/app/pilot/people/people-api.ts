import { z } from "zod";

import {
  accountCreatedSchema, followListSchema, foundPeopleSchema, memberAnswerSchema, memberRecordsSchema, myMembershipSchema, PEOPLE_REFUSALS, personPageSchema, type FollowList, type MemberAnswer, type PeopleCommand,
} from "@/domains/pilot/people/port";
import { gateRefusalSchema, NOT_ALLOWED } from "@/lib/pilot/account-contract";
import { sendSetup, type Sent } from "../setup/setup-api";

const API = "/api/pilot/people";
/** The part is not built yet, which trying again never changes. See `src/lib/pilot/not-ready.ts`. */
export const NOT_READY = "not_ready";

const refusalSchema = z.object({ code: z.string(), message: z.string().min(1) });
const READ_FAILED = "Terroir can't answer right now. Try again in a moment.";
/** Longer than making an account takes. Without an end, a dead connection would keep the person on the page. */
const GIVE_UP_MS = 30_000;
const MAYBE_SAVED = "We didn't get an answer, so we don't know if this was saved. Check the connection and send it again. Nothing is saved twice.";
const MAYBE_MADE = "We didn't get an answer, so we don't know if your account was made. Check the connection and send the form again. Sending it twice does no harm.";

export const MAYBE_DELETED = "We didn't get an answer, so we don't know if anything was deleted. Check the connection and send it again. Doing it twice does no harm.";
/** What a send without an answer says, where it is no ordinary save. */
const UNKNOWN: Partial<Record<PeopleCommand["kind"], string>> = { create_account: MAYBE_MADE, delete_account: MAYBE_DELETED };

/** Comes back to `page` after signing in. Use a plain link: /login is a document-only entrance. */
export const signInTo = (page: string) => `/login?next=${encodeURIComponent(page)}`;

/** Asks a lane's route for one view. Never throws. */
export async function readLane<T>(api: string, query: Record<string, string>, schema: z.ZodType<T>, signal?: AbortSignal): Promise<Sent<T>> {
  const sent = await sendSetup(`${api}?${new URLSearchParams(query)}`, schema, { signal });
  if (sent.ok || !sent.code.startsWith("HTTP_")) return sent;
  // The route's shared reader asks for a sign-in with a status and words, and no code.
  return sent.status === 401 ? { ...sent, code: "SETUP_AUTH_REQUIRED", message: PEOPLE_REFUSALS.SETUP_AUTH_REQUIRED.message } : { ...sent, message: READ_FAILED };
}
const read = <T>(query: Record<string, string>, schema: z.ZodType<T>, signal?: AbortSignal) => readLane(API, query, schema, signal);
/** Who is asking and where they stand. */
export const readMe = (signal?: AbortSignal) => read({ view: "me" }, myMembershipSchema, signal);
/** What this lane holds about the reader, for a copy of their data. */
export const readRecords = (signal?: AbortSignal) => read({ view: "records" }, memberRecordsSchema, signal);
/** One person's page, as far as the reader may see it. */
export const readPerson = (id: string, signal?: AbortSignal) => read({ view: "person", id }, personPageSchema, signal);
export const findPeople = (handle: string, signal?: AbortSignal) => read({ view: "find", handle }, foundPeopleSchema, signal);
export type FollowView = FollowList["view"];
/** One page of the reader's own list, from `cursor` on. */
export const readFollows = (view: FollowView, cursor: string | null, signal?: AbortSignal) =>
  read({ view, ...(cursor === null ? {} : { cursor }) }, followListSchema, signal);

type AnswerTo<C extends PeopleCommand> =
  C extends { kind: "create_account" } ? z.infer<typeof accountCreatedSchema> : Extract<MemberAnswer, { kind: C["kind"] }>;

/**
 * Sends one command, once, and never throws. A refusal keeps the server's own words, because another lane's codes come this
 * way too. No answer, or one this page can't read, is a 502 or 0: "we don't know", never "it was not saved".
 */
export async function sendPeople<C extends PeopleCommand>(command: C): Promise<Sent<AnswerTo<C>>> {
  const unknown = (status: 0 | 502): Sent<AnswerTo<C>> =>
    ({ ok: false, status, code: "NO_ANSWER", message: UNKNOWN[command.kind] ?? MAYBE_SAVED });
  try {
    // A redirect is refused, because it would send a password on to another address.
    const response = await fetch(API, {
      method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command),
      signal: AbortSignal.timeout(GIVE_UP_MS),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const answer = accountCreatedSchema.or(memberAnswerSchema).safeParse(payload);
      return answer.success && answer.data.kind === command.kind ? { ok: true, data: answer.data as AnswerTo<C> } : unknown(502);
    }
    const refusal = refusalSchema.safeParse(payload);
    if (refusal.success) return { ok: false, status: response.status, ...refusal.data };
    // The app's own gate answers with words and no code, before the route runs.
    return response.status === 403 && gateRefusalSchema.safeParse(payload).success
      ? { ok: false, status: 403, code: "NOT_ALLOWED", message: NOT_ALLOWED } : unknown(502);
  } catch {
    return unknown(0);
  }
}
