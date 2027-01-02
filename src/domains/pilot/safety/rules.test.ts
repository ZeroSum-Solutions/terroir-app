import { describe, expect, it } from "vitest";

import { actRefusal, availableActions, canContact, canReport, canSee, isUnsigned, REPORTABLE_KINDS, reviewRefusal, SHARED_KINDS, type Audience, type SeeFacts } from "./port";

const AUDIENCES: Audience[] = ["everyone", "members", "followers", "only_me"];
const see = (facts: Partial<SeeFacts>): SeeFacts =>
  ({ viewer: "member", own: false, audience: "everyone", hidden: false, deleted: false, blocked: false, withdrawn: false, follows: false, ...facts });

describe("who can see an item", () => {
  /** The whole table for an item nobody hid, deleted or blocked: everyone, members, followers, only me. */
  it.each<[string, Partial<SeeFacts>, boolean[]]>([
    ["signed out", { viewer: "signed_out" }, [true, false, false, false]],
    ["signed in, not joined", { viewer: "not_joined" }, [true, false, false, false]],
    ["member", {}, [true, true, false, false]],
    ["accepted follower", { follows: true }, [true, true, true, false]],
    ["follower whose age answer ran out", { viewer: "not_joined", follows: true }, [true, false, false, false]],
    ["author", { own: true }, [true, true, true, true]],
  ])("%s", (_who, facts, expected) => {
    expect(AUDIENCES.map((audience) => canSee(see({ ...facts, audience })))).toEqual(expected);
  });

  it("closes every audience to a blocked person, even an accepted follower", () => {
    for (const audience of AUDIENCES) expect(canSee(see({ audience, blocked: true, follows: true }))).toBe(false);
  });

  it("closes what a person shared to everyone else once they withdraw consent", () => {
    for (const audience of AUDIENCES) {
      expect(canSee(see({ audience, withdrawn: true, follows: true }))).toBe(false);
      expect(canSee(see({ audience, withdrawn: true, own: true }))).toBe(true);
    }
  });

  it("closes a hidden or deleted item to everyone, its author included", () => {
    for (const audience of AUDIENCES) for (const own of [true, false]) {
      expect(canSee(see({ audience, own, follows: true, hidden: true }))).toBe(false);
      expect(canSee(see({ audience, own, follows: true, deleted: true }))).toBe(false);
    }
  });
});

describe("who can report an item", () => {
  it("looks past a block, the follow that the block ended, and a withdrawn consent", () => {
    for (const audience of ["everyone", "members", "followers"] as const) {
      expect(canReport(see({ audience, blocked: true, follows: false }))).toBe(true);
      expect(canReport(see({ audience, withdrawn: true, follows: false }))).toBe(true);
    }
  });

  it("refuses what only the author could ever read, and what is hidden or gone", () => {
    for (const facts of [{ audience: "only_me" }, { hidden: true }, { deleted: true }] as const) {
      expect(canReport(see(facts))).toBe(false);
      expect(canReport(see({ ...facts, blocked: true, follows: true }))).toBe(false);
    }
  });

  it("refuses the author, a visitor, and a member without a current age answer", () => {
    expect(canReport(see({ own: true }))).toBe(false);
    expect(canReport(see({ viewer: "signed_out" }))).toBe(false);
    expect(canReport(see({ viewer: "not_joined" }))).toBe(false);
  });
});

describe("who can contact whom", () => {
  it("needs two different members with no block either way", () => {
    const facts = { same: false, blocked: false, bothMembers: true };
    expect(canContact(facts)).toBe(true);
    expect(canContact({ ...facts, same: true })).toBe(false);
    expect(canContact({ ...facts, blocked: true })).toBe(false);
    expect(canContact({ ...facts, bothMembers: false })).toBe(false);
  });
});

describe("who can act", () => {
  const facts = { signedIn: true, joined: true, ageConfirmed: true, consented: true, suspended: false, switchedOn: true, underAllowance: true };

  it("gives the first reason in a fixed order", () => {
    expect(actRefusal(facts)).toBeNull();
    const wrong = { signedIn: false, joined: false, ageConfirmed: false, consented: false, suspended: true, switchedOn: false, underAllowance: false };
    const order = Object.keys(wrong) as (keyof typeof wrong)[];
    const reasons = order.map((_, i) => actRefusal({ ...facts, ...Object.fromEntries(order.slice(i).map((key) => [key, wrong[key]])) }));
    expect(reasons).toEqual([
      "SETUP_AUTH_REQUIRED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED", "PEOPLE_CONSENT_NEEDED",
      "SAFETY_SUSPENDED", "SAFETY_NOT_OPEN", "SAFETY_SLOW_DOWN",
    ]);
  });
});

describe("who can decide a case", () => {
  const facts = { joined: true, ageConfirmed: true, moderator: true, suspended: false, reported: true, party: false };

  it("needs a joined moderator with a current age answer who is not suspended, and a reported item", () => {
    expect(reviewRefusal(facts)).toBeNull();
    expect(reviewRefusal({ ...facts, joined: false, ageConfirmed: false })).toBe("PEOPLE_NOT_JOINED");
    expect(reviewRefusal({ ...facts, ageConfirmed: false })).toBe("PEOPLE_AGE_NEEDED");
    expect(reviewRefusal({ ...facts, moderator: false })).toBe("SAFETY_NOT_MODERATOR");
    expect(reviewRefusal({ ...facts, suspended: true })).toBe("SAFETY_SUSPENDED");
    // Whether an item was reported is not told to anyone else.
    expect(reviewRefusal({ ...facts, moderator: false, reported: false })).toBe("SAFETY_NOT_MODERATOR");
  });

  it("answers a party to the case as if there were no case", () => {
    expect(reviewRefusal({ ...facts, party: true })).toBe(reviewRefusal({ ...facts, reported: false }));
    expect(reviewRefusal({ ...facts, party: true })).toBe("SAFETY_NOT_FOUND");
  });
});

describe("what a moderator can do to a case", () => {
  const facts = { openReports: 1, itemState: "visible", hasPerson: true, personSuspended: false } as const;

  it("offers only what would change something", () => {
    expect(availableActions(facts)).toEqual(["dismiss", "hide", "warn", "suspend"]);
    expect(availableActions({ ...facts, openReports: 0, itemState: "hidden" })).toEqual(["restore", "warn", "suspend"]);
    expect(availableActions({ ...facts, openReports: 0, personSuspended: true })).toEqual(["hide", "warn", "suspend", "lift"]);
  });

  it("can still settle a report of something deleted, or of someone who left", () => {
    expect(availableActions({ ...facts, itemState: "deleted" })).toEqual(["dismiss", "warn", "suspend"]);
    expect(availableActions({ ...facts, itemState: "deleted", hasPerson: false, personSuspended: true })).toEqual(["dismiss"]);
  });
});

it("knows what readers see without learning who wrote it", () => {
  const ofPersons = REPORTABLE_KINDS.filter((kind) => !(SHARED_KINDS as readonly string[]).includes(kind));
  expect(ofPersons.filter((kind) => isUnsigned({ kind, asPage: false, former: false }))).toEqual(["wine_price"]);
  expect(isUnsigned({ kind: "post", asPage: true, former: false })).toBe(true);
  expect(ofPersons.every((kind) => isUnsigned({ kind, asPage: false, former: true }))).toBe(true);
});
