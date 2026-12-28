import type { z } from "zod";

import { findTextSchema, foundPeopleSchema, HANDLE_MAX, HANDLE_MIN } from "@/domains/pilot/people/port";
import { signedInAccountSchema } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";
import { readFetch } from "@/lib/pilot/read-fetch";

export type Found = z.infer<typeof foundPeopleSchema>["people"][number];

export const NOT_A_HANDLE = `Type a handle or how it starts: ${HANDLE_MIN} to ${HANDLE_MAX} letters, numbers and underscores.`;
const NOT_FOUND_OUT = "We couldn’t look this up. Check the connection, then try again.";

/**
 * People whose handle is this one or starts like it, by the rules of the People lane. Never throws. The answer names
 * no account, so who is signed in is asked after it: whom somebody else may find is not for this person.
 */
export async function findPeople(typed: string, accountId: string): Promise<{ ok: true; people: Found[] } | { ok: false; words: string }> {
  const handle = findTextSchema.safeParse(typed);
  if (!handle.success) return { ok: false, words: NOT_A_HANDLE };
  try {
    const response = await readFetch(`/api/pilot/people?${new URLSearchParams({ view: "find", handle: handle.data })}`, { cache: "no-store" });
    const payload: unknown = await response.json().catch(() => null);
    if (response.ok) {
      const { people } = foundPeopleSchema.parse(payload);
      const now = await readFetch("/api/pilot/account", { cache: "no-store" });
      if (now.ok && signedInAccountSchema.parse(await now.json()).accountId === accountId) return { ok: true, people };
      // The page asks as well, and starts over for whoever is here.
      if (now.ok || now.status === 401) recheckAccount();
      return { ok: false, words: NOT_FOUND_OUT };
    }
    if (response.status === 401) recheckAccount();
    // People's route says in plain words why it refused.
    const { message } = (payload ?? {}) as { message?: unknown };
    return { ok: false, words: typeof message === "string" && message ? message : NOT_FOUND_OUT };
  } catch {
    return { ok: false, words: NOT_FOUND_OUT };
  }
}
