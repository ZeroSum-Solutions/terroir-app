"use client";

import { z } from "zod";
import { changeAnswered, pricesAnswered } from "@/domains/pilot/list/answers";
import { listChangeAnswerSchema, listChangeSchema, type ListChangeAnswer } from "@/domains/pilot/list/contract";
import { savedPricesSchema, setPricesRequestSchema, type SavedPrices } from "@/domains/pilot/pricing/contract";
import { sendSetup, type Sent } from "../setup/setup-api";
import { LIST_URL, PRICES_URL, type Asked } from "./list-api";

/**
 * A change that was sent and has no clear answer yet. The exact request is kept from before it is sent until the
 * answer to it is known, so it can only ever be sent again as it was: in this tab's session storage, and in memory
 * for a browser that refuses storage. It has its own prefix, because signing in again clears the setup page's store
 * and this must outlive that. Another account never sees it.
 */
const packageIds = z.array(z.string()).min(1);
const words = z.string();
const keptSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("change"), request: listChangeSchema, packageIds, words }).strict(),
  z.object({ kind: z.literal("prices"), request: setPricesRequestSchema, packageIds, words }).strict(),
]);
/** `packageIds` are the wines of the request, line by line; `words` say what it was, for the person. */
export type Kept = z.infer<typeof keptSchema>;

const PREFIX = "terroir:pilot-list:";
const nameOf = (asked: Asked) => `${PREFIX}${asked.accountId}:${asked.businessId}:${asked.venueId}`;
const memory = new Map<string, Kept[]>();
const inFlight = new Set<string>();

function readAll(name: string): Kept[] {
  let stored: Kept[] = [];
  try {
    stored = z.array(keptSchema).catch([]).parse(JSON.parse(sessionStorage.getItem(name) ?? "[]"));
  } catch { /* Memory still has what this page sent. */ }
  const held = memory.get(name) ?? [], known = new Set(held.map((item) => item.request.requestKey));
  return [...held, ...stored.filter((item) => !known.has(item.request.requestKey))];
}
function writeAll(name: string, all: Kept[]): void {
  if (all.length === 0) memory.delete(name); else memory.set(name, all);
  try {
    if (all.length === 0) sessionStorage.removeItem(name); else sessionStorage.setItem(name, JSON.stringify(all));
  } catch { /* It stays in memory for this visit. */ }
}

/** The oldest request without a clear answer. One that is being sent right now is not unclear yet. */
export function unclearRequest(asked: Asked): Kept | null {
  return readAll(nameOf(asked)).find((item) => !inFlight.has(item.request.requestKey)) ?? null;
}

/** What another account left in this tab is removed as soon as this one is known. */
export function forgetOtherAccounts(accountId: string): void {
  const mine = `${PREFIX}${accountId}:`;
  for (const name of [...memory.keys()]) if (!name.startsWith(mine)) memory.delete(name);
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const name = sessionStorage.key(index);
      if (name?.startsWith(PREFIX) && !name.startsWith(mine)) sessionStorage.removeItem(name);
    }
  } catch { /* Storage is optional. */ }
}

export type Outcome =
  | { state: "changed"; answer: ListChangeAnswer }
  | { state: "priced"; answer: SavedPrices }
  | { state: "refused"; status: number; code: string; message: string }
  | { state: "unclear" };

/** No answer, a sign-in answer (the route checks the session again after the work), a timeout, or a busy or failed server. */
const unclear = (sent: Extract<Sent<unknown>, { ok: false }>) => sent.status === 0 || sent.status === 401 || sent.status === 408 || sent.status === 429 || sent.status >= 500;

/**
 * Sends a kept request. "Saved" is said only when the answer matches the request line by line; anything else leaves
 * it kept. A refusal of access to a request sent before says nothing about the first time, so that one stays kept too.
 */
export async function sendKept(kept: Kept, options: { again: boolean }): Promise<Outcome> {
  const name = nameOf(kept.request), key = kept.request.requestKey;
  if (!readAll(name).some((item) => item.request.requestKey === key)) writeAll(name, [...readAll(name), kept]);
  const settle = () => writeAll(name, readAll(name).filter((item) => item.request.requestKey !== key));
  inFlight.add(key);
  try {
    let outcome: Outcome = { state: "unclear" }, sent: Sent<unknown>;
    if (kept.kind === "change") {
      const answered = await sendSetup(LIST_URL, listChangeAnswerSchema, { body: kept.request });
      if (answered.ok && changeAnswered(kept.request, kept.packageIds[0], answered.data)) outcome = { state: "changed", answer: answered.data };
      sent = answered;
    } else {
      const answered = await sendSetup(PRICES_URL, savedPricesSchema, { body: kept.request });
      if (answered.ok && pricesAnswered(kept.request, kept.packageIds, answered.data)) outcome = { state: "priced", answer: answered.data };
      sent = answered;
    }
    if (!sent.ok && !unclear(sent)) outcome = { state: "refused", status: sent.status, code: sent.code, message: sent.message };
    if (outcome.state !== "unclear" && !(outcome.state === "refused" && outcome.status === 403 && options.again)) settle();
    return outcome;
  } finally {
    inFlight.delete(key);
  }
}
