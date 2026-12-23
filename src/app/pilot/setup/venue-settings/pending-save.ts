import { z } from "zod";

import type { VenueScope } from "@/domains/pilot/venue-settings/currency-port";
import { sameScope, saveVenueSettingsRequestSchema, venueSettingsValuesSchema } from "@/domains/pilot/venue-settings/save-request";

/**
 * A save that was sent and not yet answered: the exact request with its key, and the values it was made from. Kept
 * until the server confirms or refuses it, so it can be sent again unchanged and is never saved twice.
 *
 * It lives in memory and in this tab's session storage, under the account that sent it. Memory covers a tab that
 * can't store anything; storage covers a reload. It is no unsent typing, so the clean-up of setup typing after a session
 * change leaves it: the save may still arrive, and only the account that sent it can find out. No other one is shown it.
 */
const pendingSchema = z.object({ request: saveVenueSettingsRequestSchema, base: venueSettingsValuesSchema }).strict();
export type PendingSave = z.infer<typeof pendingSchema>;

const memory = new Map<string, PendingSave>();
const nameOf = (account: string, scope: VenueScope) => `terroir:pilot-unanswered:${account}:venue-settings:${scope.venueId.toLowerCase()}`;

export function keepPending(account: string, pending: PendingSave): void {
  const name = nameOf(account, pending.request);
  memory.set(name, pending);
  try { sessionStorage.setItem(name, JSON.stringify(pending)); } catch { /* Memory still holds it. */ }
}

export function readPending(account: string, scope: VenueScope): PendingSave | null {
  const name = nameOf(account, scope);
  const held = memory.get(name) ?? stored(name);
  return held && sameScope(scope, held.request) ? held : null;
}

/** Ends this save only: a newer one kept for the same venue stays. */
export function clearPending(account: string, pending: PendingSave): void {
  const name = nameOf(account, pending.request);
  const same = (held: PendingSave | null | undefined) => held?.request.requestKey === pending.request.requestKey;
  if (same(memory.get(name))) memory.delete(name);
  try { if (same(stored(name))) sessionStorage.removeItem(name); } catch { /* Nothing to remove. */ }
}

function stored(name: string): PendingSave | null {
  try {
    const parsed = pendingSchema.safeParse(JSON.parse(sessionStorage.getItem(name) ?? "null"));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
