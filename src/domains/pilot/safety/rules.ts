import type { DecisionAction, ItemKind, SafetyRefusalCode } from "./port";

/**
 * The safety rules as plain functions. The database applies the same ones, and another lane's `fake.ts` calls
 * these through `port.ts`. Every "no" from `canSee` and `canContact` reads as a missing item, so neither says that there is a block.
 * A person can still work it out, for example from a public post that opens signed out but not signed in.
 */

/** The four words of `people/port.ts`. A message, a private club or event, a tasting note and an enquiry bring their own rule. */
export type Audience = "everyone" | "members" | "followers" | "only_me";

export type SeeFacts = {
  /** `member`: has joined, is not closed and has a current age confirmation, also when suspended or without consent. */
  viewer: "signed_out" | "not_joined" | "member";
  /** The viewer wrote the item. False for a kind in `SHARED_KINDS`. */
  own: boolean;
  audience: Audience;
  hidden: boolean;
  deleted: boolean;
  /**
   * The viewer or the author has blocked the other. The viewer is still that person when they act for a page, a club or an event.
   * False for a kind in `SHARED_KINDS`, and for what readers see only under a page's name: a block would tell who wrote it.
   */
  blocked: boolean;
  /** The author withdrew consent. False where `blocked` is always false. */
  withdrawn: boolean;
  /**
   * The viewer's follow of the author was accepted. A request that still waits does not count. For a kind in `SHARED_KINDS`, and
   * for what readers see only under a page's name, it is the viewer's follow of that page, never of the person who wrote it.
   */
  follows: boolean;
};

/**
 * `can_see`. It does not ask about a mute, which thins out lists and closes nothing. For an `everyone` item, or
 * the viewer's own, it does not ask for the age answer: a read that a signed-in person can call directly checks that first.
 * What a moderator hid is closed to its author too. The read of one's own page in `people/port.ts` does not ask this.
 */
export function canSee(facts: SeeFacts): boolean {
  if (facts.deleted || facts.hidden) return false;
  if (facts.own) return true;
  if (facts.blocked || facts.withdrawn || facts.audience === "only_me") return false;
  if (facts.audience === "everyone") return true;
  if (facts.viewer !== "member") return false;
  return facts.audience === "members" || facts.follows;
}

/**
 * A report looks past a block, a missing follow and a withdrawn consent. The author can cause each of them, so otherwise
 * someone could send abuse, block the person, and never be reported for it. The price: an item that can be reported but not
 * opened hints at a block. Only a moderator sees the copy, and their own report does not open it for them past a block (`ReviewFacts`).
 * This is for the four audiences. A kind with its own rule asks that rule first, and looks past the same three things but never
 * past the rule: someone outside a chat, a private club or an enquiry can't report what is in it.
 */
export function canReport(facts: SeeFacts): boolean {
  return facts.viewer === "member" && !facts.own && canSee({ ...facts, blocked: false, withdrawn: false, follows: true });
}

/** `bothMembers`: both have joined, and the one being contacted has not withdrawn consent. */
export type ContactFacts = { same: boolean; blocked: boolean; bothMembers: boolean };

/** `can_contact`: a message, an invite, a follow, an RSVP or an enquiry between two people, also when one acts for a page or a club. */
export function canContact(facts: ContactFacts): boolean {
  return facts.bothMembers && !facts.same && !facts.blocked;
}

export type ActFacts = {
  signedIn: boolean;
  joined: boolean;
  ageConfirmed: boolean;
  consented: boolean;
  suspended: boolean;
  /** The switch of the kind being written; true for an act that writes nothing reportable. A reportable kind without a row is off. */
  switchedOn: boolean;
  /** False once the person has used up the allowance. An action without an allowance is refused, never unlimited. */
  underAllowance: boolean;
};

/**
 * `assert_can_act`: the first reason why this person may not write now, or null. Asked on every write that adds,
 * changes or sends something. Never asked when a person takes something back or says no: delete, narrow, unfollow, leave, cancel.
 */
export function actRefusal(facts: ActFacts): SafetyRefusalCode | null {
  if (!facts.signedIn) return "SETUP_AUTH_REQUIRED";
  if (!facts.joined) return "PEOPLE_NOT_JOINED";
  if (!facts.ageConfirmed) return "PEOPLE_AGE_NEEDED";
  if (!facts.consented) return "PEOPLE_CONSENT_NEEDED";
  if (facts.suspended) return "SAFETY_SUSPENDED";
  if (!facts.switchedOn) return "SAFETY_NOT_OPEN";
  return facts.underAllowance ? null : "SAFETY_SLOW_DOWN";
}

export type ReviewFacts = {
  /** Has an open profile. */
  joined: boolean;
  /** Has a current age answer. Consent is not asked, because a decision shares nothing. */
  ageConfirmed: boolean;
  /** Granted by the local script and not taken back. */
  moderator: boolean;
  suspended: boolean;
  /**
   * Somebody reported the item. When a block stands between the moderator and the writer, somebody else than the moderator, also
   * for what readers see only under a page's name. A kind in `SHARED_KINDS` has no writer here.
   */
  reported: boolean;
  /** The moderator wrote the item or a reported version of it, also under an earlier member id, or belongs to its page or club. */
  party: boolean;
};

/**
 * `can_review`: may this person open and decide this case? The desk itself asks all but the last line. A party gets the
 * same answer as for a case that does not exist.
 */
export function reviewRefusal(facts: ReviewFacts): SafetyRefusalCode | null {
  if (!facts.joined) return "PEOPLE_NOT_JOINED";
  if (!facts.ageConfirmed) return "PEOPLE_AGE_NEEDED";
  if (!facts.moderator) return "SAFETY_NOT_MODERATOR";
  if (facts.suspended) return "SAFETY_SUSPENDED";
  return facts.reported && !facts.party ? null : "SAFETY_NOT_FOUND";
}

export type CaseFacts = {
  openReports: number;
  itemState: "visible" | "hidden" | "deleted";
  /**
   * One person wrote the item and the account still exists, even if that profile is closed. False for a kind in `SHARED_KINDS`, and
   * once the account is deleted, also when its row is kept (a soft delete).
   */
  hasPerson: boolean;
  personSuspended: boolean;
};

/** What a moderator can do to a case now, in the order the desk shows it. */
export function availableActions(facts: CaseFacts): DecisionAction[] {
  const can: Record<DecisionAction, boolean> = {
    dismiss: facts.openReports > 0,
    hide: facts.itemState === "visible",
    restore: facts.itemState === "hidden",
    warn: facts.hasPerson,
    suspend: facts.hasPerson,
    lift: facts.hasPerson && facts.personSuspended,
  };
  return (Object.keys(can) as DecisionAction[]).filter((action) => can[action]);
}

/**
 * Whether readers see the item without learning who wrote it, or who that person is now: a price, a post by a producer's page (`asPage`), and
 * whatever was written under a profile that is closed (`former`). Whoever reported one reads that a moderator acted, and when, and may see it
 * still there. So nothing that carries the person's name may change at that moment.
 */
export function isUnsigned({ kind, asPage, former }: { kind: ItemKind; asPage: boolean; former: boolean }): boolean {
  return kind === "wine_price" || asPage || former;
}
