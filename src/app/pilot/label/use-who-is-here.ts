"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useState } from "react";

import type { LabelView } from "@/domains/pilot/label/port";
import { AGE_RULE } from "@/domains/pilot/people/port";
import { AGE_NEEDED } from "@/lib/pilot/age-contract";
import { askForAge } from "@/lib/pilot/age-visit";
import { confirmAccount, recheckAccount } from "@/lib/pilot/page-account";
import { confirmedAt, failedAt, heldBy, type Confirmed } from "../setup/held-screen";
import { useSessionRevision } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { readLabel, type Got, type Refused } from "./label-api";
import { dropSearch, dropSearchOfOthers } from "./last-search";

/** The server knows the age of a member who is signed in, and asks everybody else. So the sign-in ended, or it is another account now. */
export const AGE_UNKNOWN = "age_unknown";
const NOT_KNOWN: Refused = {
  ok: false, code: AGE_UNKNOWN,
  words: `We can’t tell any more that you are ${AGE_RULE.minimumAge} or older, so this page started over. Confirm your age, or sign in again.`,
};
const ENDED = "Your sign-in ended, so this page started over.";
const CHANGED = "The account on this device changed, so this page started over.";

/**
 * `visit` grows when somebody else is here than before, a visitor included, so nobody finds what that person looked for.
 * `changes` is how often the sign-in had changed.
 */
type Here = { accountId: string | null; photos: boolean; visit: number; changes: number };
type Standing = { here: Here | null; confirmed: Confirmed; refused: Refused | null; notice: string };

/**
 * Who is here and whether photos can be read. It is asked again on every return to the tab and on every change of the sign-in,
 * and the page is `held` until the answer is there. The same person then finds everything as it was. For anybody else the
 * page starts over and says so.
 */
export function useWhoIsHere() {
  const router = useRouter();
  const { checks, changes } = useSessionRevision();
  const [standing, setStanding] = useState<Standing>({ here: null, confirmed: { checked: null, failed: null }, refused: null, notice: "" });

  const arrived = useEffectEvent((answer: Got<LabelView>) => {
    const before = standing.here;
    // Whoever is refused, the next one doesn't find what somebody looked for before.
    if (!answer.ok && answer.code !== "no_answer") dropSearch();
    if (answer.ok) {
      const { accountId, photos } = answer.value;
      dropSearchOfOthers(accountId);
      // Somebody else than the rest of the page shows: every part of it asks again, this one too.
      if (accountId !== null && !confirmAccount(accountId)) return;
      // Two visitors can't be told apart. When the sign-in changed since, somebody was signed in between them.
      const same = before !== null && before.accountId === accountId && (accountId !== null || before.changes === changes);
      setStanding({
        here: { accountId, photos, visit: same ? before.visit : (before?.visit ?? 0) + 1, changes }, confirmed: confirmedAt(checks), refused: null,
        notice: same ? standing.notice : !before ? "" : accountId === null ? ENDED : CHANGED,
      });
    } else if (answer.code === "no_answer") {
      // Nobody loses what they typed to a weak connection.
      setStanding((now) => ({ ...now, confirmed: failedAt(checks, answer.words) }));
    } else if (answer.code === AGE_NEEDED && (before?.accountId || standing.refused?.code === AGE_UNKNOWN)) {
      // Not to the age page without a word: a member gave their answer long ago.
      setStanding({ here: null, confirmed: confirmedAt(checks), refused: NOT_KNOWN, notice: "" });
    } else {
      const leaves = askForAge(answer.code, router);
      setStanding({ here: null, confirmed: confirmedAt(checks), refused: leaves ? null : answer, notice: "" });
    }
  });
  useEffect(() => {
    const stop = new AbortController();
    readLabel(null, stop.signal).then((answer) => { if (!stop.signal.aborted) arrived(answer); }, () => undefined);
    return () => stop.abort();
  }, [checks]);

  const held = heldBy(standing.confirmed, checks);
  useRetryOnReconnect(held !== null && held.message !== null, recheckAccount);
  return {
    ...standing, held,
    /** Nothing is known yet, and nothing has failed. */
    first: standing.here === null && standing.refused === null && standing.confirmed.failed === null,
    /** The reason why the page started over goes once the person goes on. */
    unsay: () => setStanding((now) => (now.notice === "" ? now : { ...now, notice: "" })),
  };
}
