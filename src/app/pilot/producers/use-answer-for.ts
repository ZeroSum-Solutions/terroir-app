import { useCallback, useRef } from "react";

import { recheckAccount } from "@/lib/pilot/page-account";
import type { Answered, Refused } from "./producers-api";

const CHANGED: Refused = { ok: false, code: "ACCOUNT_CHANGED", words: "Someone else is signed in on this device now." };
/** The refusals that put in doubt who is here. */
export const inDoubt = (code: Refused["code"] | undefined) => code === "ACCOUNT_CHANGED" || code === "SETUP_AUTH_REQUIRED";

/**
 * What an answer is worth to the account that asked, null for a list that reads the same for everyone: one that was made for
 * somebody else is a refusal. When a refusal puts in doubt who is here, that is asked again, once until a read is answered
 * another way. If it doesn't help, the refusal stays on screen instead of a page that asks for ever.
 */
export function useAnswerFor(accountId: string | null) {
  const asked = useRef(false);
  return useCallback(<T,>(sent: Answered<T>): Answered<T> => {
    const answer = sent.ok && sent.accountId !== accountId ? CHANGED : sent;
    const doubted = !answer.ok && inDoubt(answer.code);
    if (doubted && !asked.current) recheckAccount();
    asked.current = doubted;
    return answer;
  }, [accountId]);
}
