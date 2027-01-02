import type { z } from "zod";

import {
  matchesWinesResult, winesResultSchema, winesViewAnswerSchema, type CatalogEntry, type FactField, type PickedWine, type Vintage, type WineOwner, type WinesCommand, type WinesRequest, type WinesResult, type WinesView,
} from "@/domains/pilot/wines/port";
import { mayPass } from "../setup/held-screen";
import { sendSetup, type Refused, type Sent } from "../setup/setup-api";
import type { Asked } from "./find-address";

const API = "/api/pilot/wines";
/** The part is not built yet, which trying again never changes. See `src/lib/pilot/not-ready.ts`. */
export const NOT_READY = "not_ready";
/** Another try never changes these. */
export const isFinal = ({ code }: Refused) => code === NOT_READY || code === "SETUP_ACTOR_DISABLED";
const READ_FAILED = "Terroir can't answer right now. Try again in a moment.";
const UNSURE = "We don't know if this was saved. Check the list before you try again.";
/** The route doesn't know what became of the command, or gave no code, and the shared sender made one up. */
const UNKNOWN = /^(?:WINES_UNCONFIRMED|HTTP_\d+|OFFLINE|SETUP_UNREADABLE)$/;
/** Without an end, a dead connection would keep the button busy. */
const GIVE_UP_MS = 30_000;

export const wineAddress = ({ wineId, editionId }: PickedWine) => `/pilot/wines?${new URLSearchParams({ id: wineId, ...(editionId === null ? {} : { edition: editionId }) })}`;
/** The page of a catalog's wine that nobody made a page of yet. X-Wines is the catalog when the address names none. */
export const entryAddress = ({ catalog, entryId }: CatalogEntry, vintage: Vintage | null) =>
  `/pilot/wines?${new URLSearchParams({ entry: entryId, ...(catalog === "xwines" ? {} : { catalog }), ...(vintage === null ? {} : { vintage: String(vintage) }) })}`;
/** Comes back to `page` after signing in. Use a plain link: /login is a document-only entrance. */
export const signInTo = (page: string) => `/login?next=${encodeURIComponent(page)}`;

/** The shared reader answers some faults with a status and no code. Its words are about setup. */
async function read<V extends WinesView>(view: V, query: Record<string, string>, signal: AbortSignal) {
  const sent = await sendSetup(`${API}?${new URLSearchParams({ view, ...query })}`, winesViewAnswerSchema(view), { signal });
  return sent.ok || !sent.code.startsWith("HTTP_") ? sent : { ...sent, message: READ_FAILED };
}
/** One page, the same for everyone, and who is signed in here. */
export const readWine = (id: string, edition: string | null, signal: AbortSignal) => read("wine", { id, ...(edition === null ? {} : { edition }) }, signal);
/** One wine of a catalog, the same for everyone. It names the page that was made from it, if there is one. */
export const readEntry = (entry: CatalogEntry, signal: AbortSignal) => read("entry", { ...entry }, signal);
/** The reader's own wines that are linked to the page `id`, or with null those that are linked to none. */
export const readMine = (id: string | null, cursor: string | null, signal: AbortSignal) =>
  read("mine", { ...(id === null ? {} : { id }), ...(cursor === null ? {} : { cursor }) }, signal);
/** Wines that have a page, and with words also those that only a catalog lists. Everyone gets the same ones. */
export const readFound = (asked: Asked & { from?: "page" }, cursor: string | null, signal: AbortSignal) =>
  read("find", { ...asked, ...(cursor === null ? {} : { cursor }) }, signal);
/** What there is to browse by. The regions are those of `country`, or with an empty one those of every country. */
export const readChoices = (country: string, signal: AbortSignal) => read("choices", country === "" ? {} : { country }, signal);

/** For moderators: the pairs of pages that somebody says are one wine, the longest waiting first. */
export const readMerges = (cursor: string | null, signal: AbortSignal) => read("merges", cursor === null ? {} : { cursor }, signal);

export type LinkCommand = { kind: "link" | "unlink"; owner: WineOwner; packageId: string; wineId: string };
/**
 * Sends one press, once, and never throws. Each press is a new command: the server answers `unchanged` when it is so already,
 * and an old key would bring back an old answer after the link was changed on another device. So after an answer that never came,
 * the page offers the press again only once it has read what is stored.
 */
export async function sendLink(accountId: string, command: LinkCommand): Promise<Sent<unknown>> {
  const request: WinesRequest = { version: 1, accountId, operationKey: crypto.randomUUID(), command };
  const sent = await sendSetup(API, winesResultSchema.refine((result) => matchesWinesResult(request, result)), { body: request, signal: AbortSignal.timeout(GIVE_UP_MS) });
  return !sent.ok && mayPass(sent) && UNKNOWN.test(sent.code) ? { ...sent, message: UNSURE } : sent;
}

/**
 * Sends one command under the caller's key. Never throws. After an answer that never came, the same command under the same key does
 * nothing twice.
 */
async function send<C extends WinesCommand>(accountId: string, operationKey: string, command: C): Promise<Sent<Extract<WinesResult, { kind: C["kind"] }>>> {
  const request: WinesRequest = { version: 1, accountId, operationKey, command };
  // An answer to another kind of command doesn't match either.
  const answer = winesResultSchema.refine((result) => matchesWinesResult(request, result)) as unknown as z.ZodType<Extract<WinesResult, { kind: C["kind"] }>>;
  return sendSetup(API, answer, { body: request, signal: AbortSignal.timeout(GIVE_UP_MS) });
}

export type AddCommand = Extract<WinesCommand, { kind: "add_wine" }>;
export type AddResult = Extract<WinesResult, { kind: "add_wine" }>["result"];
export async function sendWine(accountId: string, operationKey: string, command: AddCommand): Promise<Sent<AddResult>> {
  const sent = await send(accountId, operationKey, command);
  return sent.ok ? { ok: true, data: sent.data.result } : sent;
}

/** For a vintage that a page lacks. */
export const sendVintage = (accountId: string, operationKey: string, wineId: string, vintage: Vintage) => send(accountId, operationKey, { kind: "add_vintage", wineId, vintage });
/** Says that two pages are one wine: `wineId` would go, and `intoId` would stay. A moderator decides. */
export const sendSuggestion = (accountId: string, operationKey: string, wineId: string, intoId: string) => send(accountId, operationKey, { kind: "suggest_merge", wineId, intoId });
/** A moderator's answer to a pair of pages. A yes can't be taken back. */
export const sendDecision = (accountId: string, operationKey: string, mergeId: string, accept: boolean) => send(accountId, operationKey, { kind: "decide_merge", mergeId, accept });
/** A moderator compared the page with its label. The `wrong` facts go, and the rest counts as checked. `seen` is the version of the facts that they read. */
export const sendCheck = (accountId: string, operationKey: string, wineId: string, seen: string, wrong: FactField[]) => send(accountId, operationKey, { kind: "check_wine", wineId, seen, wrong });
