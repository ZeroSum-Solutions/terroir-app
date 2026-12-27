"use client";

import { useCallback, useRef } from "react";

import { recheckAccount } from "@/lib/pilot/page-account";
import type { Refused } from "./form-parts";

/** Refusals about who is asking and not about what was asked. The page around finds out first, and changes by itself. */
const ABOUT_WHO = new Set(["SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED"]);

/**
 * For a part of a page: asks the page once who is here when a read is refused for that, and answers true. When the read is
 * refused again after that, it answers false and the part says why, because asking on would never end. Pass null for a read
 * that worked.
 */
export function useWhoAgain(): (refused: Refused | null) => boolean {
  const asked = useRef(false);
  return useCallback((refused) => {
    if (refused !== null && (!ABOUT_WHO.has(refused.code) || asked.current)) return false;
    asked.current = refused !== null;
    if (asked.current) recheckAccount();
    return asked.current;
  }, []);
}
