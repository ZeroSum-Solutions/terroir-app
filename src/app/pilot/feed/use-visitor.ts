"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo } from "react";

import { askForAge } from "@/lib/pilot/age-visit";
import type { Refused } from "../people/form-parts";
import { NOT_READY } from "../people/people-api";
import { useSessionRevision, type Sent } from "../setup/setup-api";
import { closes } from "./use-rows";

/** For a part that visitors read too: what it is refused says nothing about a sign-in that ended. */
export const asItIs = (why: Refused | null) => why;
/** What a part of a page needs no words for: the page around finds out by itself who is here and what is gone, and Terroir hasn't opened the rest yet. */
export const isQuiet = (why: Refused) => closes(why) || why.code === NOT_READY;

/** Who a part is read for. It is new after each return to the tab, and with each `turn`, so all of the part is read again. */
export function useReader(accountId: string | null, turn = 0) {
  const { checks } = useSessionRevision();
  return useMemo(() => ({ accountId, check: checks, turn }), [accountId, checks, turn]);
}

/**
 * For the main read of a visitor's page. Before they said how old they are, the age page opens and comes back here. Then this page has
 * no answer to show any more, so the read never ends.
 */
export function useAgeFirst() {
  const router = useRouter();
  return useCallback(async <T>(sent: Sent<T>, signal: AbortSignal): Promise<Sent<T>> =>
    !sent.ok && !signal.aborted && askForAge(sent.code, router) ? new Promise<never>(() => {}) : sent, [router]);
}
