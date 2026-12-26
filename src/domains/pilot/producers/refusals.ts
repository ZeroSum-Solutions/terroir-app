import { MEDIA_REFUSALS } from "@/domains/pilot/media/port";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";

/** Every refusal, with the status and the plain message a route answers. The database raises the code. */
export const PRODUCER_REFUSALS = {
  SETUP_AUTH_REQUIRED: SAFETY_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: SAFETY_REFUSALS.SETUP_ACTOR_DISABLED,
  ACCOUNT_CHANGED: SAFETY_REFUSALS.ACCOUNT_CHANGED,
  PEOPLE_NOT_JOINED: PEOPLE_REFUSALS.PEOPLE_NOT_JOINED,
  PEOPLE_AGE_NEEDED: PEOPLE_REFUSALS.PEOPLE_AGE_NEEDED,
  PEOPLE_CONSENT_NEEDED: PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED,
  PEOPLE_NOT_FOUND: PEOPLE_REFUSALS.PEOPLE_NOT_FOUND,
  SAFETY_SUSPENDED: SAFETY_REFUSALS.SAFETY_SUSPENDED,
  SAFETY_NOT_OPEN: SAFETY_REFUSALS.SAFETY_NOT_OPEN,
  SAFETY_SLOW_DOWN: SAFETY_REFUSALS.SAFETY_SLOW_DOWN,
  SAFETY_NOT_MODERATOR: SAFETY_REFUSALS.SAFETY_NOT_MODERATOR,
  MEDIA_NOT_FOUND: MEDIA_REFUSALS.MEDIA_NOT_FOUND,
  MEDIA_ITEM_FULL: MEDIA_REFUSALS.MEDIA_ITEM_FULL,
  PRODUCER_REQUEST_INVALID: { status: 400, message: "Something in this request isn't right. Nothing was saved." },
  PRODUCER_KEY_CONFLICT: { status: 409, message: "This request was already used for something else. Nothing new was saved." },
  /** One answer for a missing page and a hidden one. */
  PRODUCER_NOT_FOUND: { status: 404, message: "We can't find that producer. It may have been removed." },
  PRODUCER_EXISTS: { status: 409, message: "There is already a page with this name in this country. Search for it." },
  PRODUCER_CLAIMED: { status: 409, message: "This producer already has a team here. Ask them to add you, or report the page if they don't work there." },
  PRODUCER_NOT_ON_TEAM: { status: 403, message: "You aren't on this producer's team." },
  PRODUCER_MANAGERS_ONLY: { status: 403, message: "Only a manager of this page can do that." },
  /** Only for the page's team, for somebody whose invitation waits, and for a moderator. Anybody else: as if there were no page or invitation. */
  PRODUCER_HIDDEN: { status: 403, message: "A moderator hid this page, so nobody can do that now." },
  /** For somebody who writes to a page. */
  PRODUCER_NO_TEAM: { status: 409, message: "Nobody who runs this page now would read this. Nothing was sent." },
  PRODUCER_STALE: { status: 409, message: "This changed after you opened it. Nothing was saved. Look at it again." },
  /** One answer for a claim or an invitation that was answered or taken back, and for one that never was. */
  PRODUCER_GONE: { status: 409, message: "That isn't waiting any more. Reload the page." },
  PRODUCER_LAST_MANAGER: { status: 409, message: "You're the only manager. Make somebody else a manager first." },
  PRODUCER_SELF: { status: 400, message: "You can't do this to yourself. You can leave the team instead." },
  PRODUCER_PERSON_UNAVAILABLE: { status: 409, message: "This person can't run a page now. Nothing was saved." },
  /** Any of the three limits above that a yes, a claim or an invitation would pass. */
  PRODUCER_FULL: { status: 409, message: "That's as many as there can be. Nothing was saved." },
} as const satisfies Record<string, { status: number; message: string }>;
export type ProducerRefusalCode = keyof typeof PRODUCER_REFUSALS;
export function isProducerRefusal(code: string): code is ProducerRefusalCode {
  return Object.hasOwn(PRODUCER_REFUSALS, code);
}
