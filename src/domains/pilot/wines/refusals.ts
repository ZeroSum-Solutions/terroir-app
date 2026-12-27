import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";

/**
 * The refusals of this port, with the status and the plain message a route answers. The database raises the code as its message.
 * A command and the `merges` read can also get any refusal of `assert_can_act` or `moderator_refusal` (`reviewRefusal` in
 * `safety/rules.ts`, all but its last line). Those keep their own lane's words.
 */
export const WINES_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: { status: 403, message: "This account is turned off, so nothing was changed." },
  [ACCOUNT_CHANGED]: { status: 409, message: "Someone else is signed in on this device now, so nothing was saved." },
  WINES_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was saved." },
  WINES_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** One answer for missing and hidden. */
  WINES_NOT_FOUND: { status: 404, message: "We can't find that wine. It may have been removed." },
  /** One answer for missing, somebody else's, and a wine the restaurant no longer sells. */
  WINES_OWN_NOT_FOUND: { status: 404, message: "We can't find that bottle among your wines. Nothing was saved." },
  WINES_YEAR_AHEAD: { status: 422, message: "That vintage is still to come. Check the year. Nothing was saved." },
  WINES_OWN_PAGE: { status: 403, message: "You added this page, so another moderator has to check it. Nothing was saved." },
  WINES_FACTS_CHANGED: { status: 409, message: "This page changed while you were checking it. Reload and look again. Nothing was saved." },
  WINES_SAME_PAGE: { status: 400, message: "Both of these are the same page already. Nothing was saved." },
  WINES_MERGE_GONE: { status: 409, message: "This was settled already, or a page was removed or became part of another. Reload and look again. Nothing was saved." },
} as const satisfies Record<string, { status: number; message: string }>;
export type WinesRefusalCode = keyof typeof WINES_REFUSALS;
export function isWinesRefusal(code: string): code is WinesRefusalCode {
  return Object.hasOwn(WINES_REFUSALS, code);
}
