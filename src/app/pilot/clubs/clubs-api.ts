import { z } from "zod";

import {
  CLUBS_REFUSALS, CLUBS_VIEWS, clubsResultSchema, clubsViewAnswerSchema, EVENTS_REFUSALS, EVENTS_VIEWS, eventsCommandSchema, eventsResultSchema,
  eventsViewAnswerSchema, isClubsRefusal, isEventsRefusal, matchesClubsResult, matchesEventsResult, type ClubsCommand, type ClubsQuery,
  type ClubsRefusalCode, type ClubsResult, type EventsCommand, type EventsQuery, type EventsRefusalCode, type EventsResult,
} from "@/domains/pilot/clubs/port";
import { foundPeopleSchema } from "@/domains/pilot/people/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { readFetch } from "@/lib/pilot/read-fetch";

/** Clubs and their tastings have a route each, and one way to ask and to answer. */
const CLUBS_API = "/api/pilot/clubs", EVENTS_API = `${CLUBS_API}/events`;
export type Query = ClubsQuery | EventsQuery;
type Views = typeof CLUBS_VIEWS & typeof EVENTS_VIEWS;
export type View = keyof Views;
export type Read<V extends View> = z.infer<Views[V]>;
const isEventsView = (view: View): view is EventsQuery["view"] => view in EVENTS_VIEWS;
export type Command = ClubsCommand | EventsCommand;
export type ResultOf<C extends Command> = C extends ClubsCommand ? ClubsResult : EventsResult;
const EVENT_KINDS: ReadonlySet<string> = new Set(eventsCommandSchema.options.map(({ shape }) => shape.kind.value));
const isEventsCommand = (command: Command): command is EventsCommand => EVENT_KINDS.has(command.kind);
type Request<C extends Command> = { version: 1; accountId: string; operationKey: string; command: C };

/** After this long without an answer the outcome is unknown, never a failure. */
const SEND_LIMIT_MS = 20_000;

/** `unknown`: a command or a read had no clear answer. */
export type Refused = {
  ok: false; code: ClubsRefusalCode | EventsRefusalCode | typeof AGE_NEEDED | "not_ready" | "refused" | "unknown"; words: string; /** The command may have been carried out all the same. */ unclear?: true;
};
export type Sent<T> = { ok: true; value: T } | Refused;

const refused = (code: Refused["code"], words: string): Refused => ({ ok: false, code, words });
/** Nobody knows yet whether a command was carried out. */
export const NOT_KNOWN = refused("unknown", "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.");
const NOT_READ = refused("unknown", "We couldn’t load this. Check the connection, then try again.");
const refusalSchema = z.object({ code: z.string().optional(), message: z.string().optional() });

/** What the port says of a refusal. Null for one from anywhere else. */
const messageOf = (code: string) => (isClubsRefusal(code) ? CLUBS_REFUSALS[code].message : isEventsRefusal(code) ? EVENTS_REFUSALS[code].message : null);
/** What is asked before anybody looks if a command was carried out already. */
const ASKED_FIRST = new Set<Refused["code"]>(["SETUP_AUTH_REQUIRED", ACCOUNT_CHANGED, "SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED"]);
/**
 * The sign-in can end after a command was carried out, so that answer doesn't say if it was. After an earlier try without a clear
 * answer, only the port can tell, once it has looked: a refusal from anywhere else is about this try alone.
 */
const isUnclear = ({ code }: Refused, isAgain: boolean) =>
  code === "unknown" || code === "SETUP_AUTH_REQUIRED" || (isAgain && (messageOf(code) === null || ASKED_FIRST.has(code)));

/** The refusal in the port's words. A read saves nothing, so it doesn't speak of that. */
async function refusedWith(response: Response, isRead: boolean): Promise<Refused> {
  // The shared reader of the routes asks for a sign-in with a status and words, and no code. An address without a route has no
  // code either: tastings may come later than clubs do.
  const { code = response.status === 401 ? "SETUP_AUTH_REQUIRED" : response.status === 404 ? "not_ready" : "", message = "" } = refusalSchema.safeParse(await response.json().catch(() => null)).data ?? {}, words = messageOf(code);
  if (words !== null) return refused(code as ClubsRefusalCode | EventsRefusalCode, isRead ? words.replace(/ Nothing (new |you entered )?was saved\.|, so nothing was (saved|changed)/, "") : words);
  if (code === AGE_NEEDED) return refused(code, message);
  if (code === "not_ready") return refused(code, "This part of Terroir is not ready yet.");
  if (isRead) return NOT_READ;
  if (response.status === 408 || response.status >= 500) return NOT_KNOWN;
  return refused("refused", "Terroir didn’t accept this, so nothing was saved. Reload the page and try again.");
}

/** The answers that are on their way, by the key of the command. */
const awaited = new Map<string, Promise<Sent<ClubsResult | EventsResult>>>();
export const answerTo = <C extends Command>(operationKey: string) => (awaited.get(operationKey) as Promise<Sent<ResultOf<C>>> | undefined) ?? null;
/** Ends once every command has its answer that is on its way now. Null when there is none. */
export const allAnswered = () => (awaited.size === 0 ? null : Promise.allSettled([...awaited.values()]));
/** Never throws. The same command again, while it is on its way, isn't sent twice: it hears the same answer. `isAgain`: an earlier try had no clear answer. */
export function sendClubs<C extends Command>(request: Request<C>, isAgain = false): Promise<Sent<ResultOf<C>>> {
  const before = answerTo<C>(request.operationKey);
  if (before) return before;
  const answer = post(request).then((sent) => (!sent.ok && isUnclear(sent, isAgain) ? { ...sent, unclear: true as const } : sent)).finally(() => awaited.delete(request.operationKey));
  awaited.set(request.operationKey, answer);
  return answer;
}

/** Null for an answer that doesn't prove the request was carried out. It counts as unknown. */
function proven({ command, ...request }: Request<Command>, body: unknown): ClubsResult | EventsResult | null {
  if (isEventsCommand(command)) {
    const result = eventsResultSchema.parse(body);
    return matchesEventsResult({ ...request, command }, result) ? result : null;
  }
  const result = clubsResultSchema.parse(body);
  return matchesClubsResult({ ...request, command }, result) ? result : null;
}
async function post<C extends Command>(request: Request<C>): Promise<Sent<ResultOf<C>>> {
  try {
    const response = await fetch(isEventsCommand(request.command) ? EVENTS_API : CLUBS_API, {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    if (!response.ok) return await refusedWith(response, false);
    const value = proven(request, await response.json());
    return value ? { ok: true, value: value as ResultOf<C> } : NOT_KNOWN;
  } catch {
    return NOT_KNOWN;
  }
}

/** Never throws, except for the caller's own stop. An answer made for another account, or for a visitor, is never shown to this one. */
export async function readClubs<Q extends Query>(query: Q, accountId: string | null, signal: AbortSignal): Promise<Sent<Read<Q["view"]>>> {
  const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined);
  const view: View = query.view, isEvents = isEventsView(view);
  try {
    const response = await readFetch(`${isEvents ? EVENTS_API : CLUBS_API}?${new URLSearchParams(given)}`, { cache: "no-store", signal });
    if (!response.ok) return await refusedWith(response, true);
    const answer = (isEvents ? eventsViewAnswerSchema(view) : clubsViewAnswerSchema(view)).parse(await response.json());
    if (answer.accountId !== accountId) return refused(ACCOUNT_CHANGED, "Someone else is signed in on this device now.");
    return { ok: true, value: answer.body as Read<Q["view"]> };
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}

/** The members of Terroir whose handle starts with this, to invite one. Never throws, except for the caller's own stop. */
export async function findMembers(handle: string, signal: AbortSignal): Promise<Sent<z.infer<typeof foundPeopleSchema>["people"]>> {
  try {
    const response = await readFetch(`/api/pilot/people?${new URLSearchParams({ view: "find", handle })}`, { cache: "no-store", signal });
    return response.ok ? { ok: true, value: foundPeopleSchema.parse(await response.json()).people } : await refusedWith(response, true);
  } catch {
    signal.throwIfAborted();
    return NOT_READ;
  }
}
