import {
  matchesWinesResult, winesResultSchema, winesViewAnswerSchema, type PickedWine, type WineOwner, type WinesRequest,
} from "@/domains/pilot/wines/port";
import { mayPass } from "../setup/held-screen";
import { sendSetup, type Refused, type Sent } from "../setup/setup-api";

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
/** Comes back to `page` after signing in. Use a plain link: /login is a document-only entrance. */
export const signInTo = (page: string) => `/login?next=${encodeURIComponent(page)}`;

/** The shared reader answers some faults with a status and no code. Its words are about setup. */
async function read<V extends "wine" | "mine">(view: V, query: Record<string, string>, signal: AbortSignal) {
  const sent = await sendSetup(`${API}?${new URLSearchParams({ view, ...query })}`, winesViewAnswerSchema(view), { signal });
  return sent.ok || !sent.code.startsWith("HTTP_") ? sent : { ...sent, message: READ_FAILED };
}
/** One page, the same for everyone, and who is signed in here. */
export const readWine = (id: string, edition: string | null, signal: AbortSignal) => read("wine", { id, ...(edition === null ? {} : { edition }) }, signal);
/** The reader's own wines that are linked to the page `id`, or with null those that are linked to none. */
export const readMine = (id: string | null, cursor: string | null, signal: AbortSignal) =>
  read("mine", { ...(id === null ? {} : { id }), ...(cursor === null ? {} : { cursor }) }, signal);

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
