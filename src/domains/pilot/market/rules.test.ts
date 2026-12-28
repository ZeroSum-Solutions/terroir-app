import { describe, expect, it } from "vitest";

import {
  canReportEnquiry, canReportListing, canSeeEnquiry, canSeeListing, LISTING_STATES, listingState, sellerSteps,
  type EnquirySeen, type ListingFacts, type ListingSeen, type ListingState,
} from "./rules";

describe("what a listing is", () => {
  const facts: ListingFacts = { ended: false, agreed: false, bottleGone: false, sellerAway: false, expired: false };

  it("gives the first state that holds, and is open only when nothing stands in the way", () => {
    expect(listingState(facts)).toBe("open");
    const order: [keyof ListingFacts, ListingState][] = [
      ["ended", "ended"], ["agreed", "agreed"], ["bottleGone", "bottle_gone"], ["sellerAway", "paused"], ["expired", "expired"],
    ];
    order.forEach(([fact, state], index) => {
      expect(listingState({ ...facts, [fact]: true })).toBe(state);
      expect(listingState({ ...facts, ...Object.fromEntries(order.slice(index).map(([name]) => [name, true])) })).toBe(state);
    });
  });

  it.each<[ListingState, boolean, string[]]>([
    ["open", false, ["change", "accept", "take_down"]],
    ["agreed", false, ["reopen", "finish", "take_down"]],
    ["agreed", true, ["finish", "take_down"]],
    ["bottle_gone", true, ["take_down"]],
    ["paused", false, ["take_down"]],
    ["expired", false, ["change", "take_down"]],
    ["ended", false, []],
    ["ended", true, []],
  ])("lets the seller of a listing that is %s (bottle gone: %s) do %j", (state, bottleGone, steps) => {
    expect(sellerSteps({ state, bottleGone })).toEqual(steps);
  });
});

const seen = { viewer: "member", own: false, hidden: false, deleted: false, blocked: false, withdrawn: false } as const;
const shut = [{ hidden: true }, { deleted: true }] as const;
const between = [{ blocked: true }, { withdrawn: true }] as const;

describe("who sees and reports a listing", () => {
  const see = (facts: Partial<ListingSeen>) => canSeeListing({ ...seen, state: "open", enquired: false, ...facts });
  const report = (facts: Partial<ListingSeen>) => canReportListing({ ...seen, state: "open", enquired: false, ...facts });

  it("shows members the open ones only, those who asked all but a paused one, and the seller every state", () => {
    for (const state of LISTING_STATES) {
      expect(see({ state }), state).toBe(state === "open");
      expect(see({ state, enquired: true }), state).toBe(state !== "paused");
      expect(see({ state, own: true }), state).toBe(true);
      expect(report({ state }), state).toBe(state === "open");
      expect(report({ state, enquired: true }), state).toBe(true);
    }
  });

  it("shows nothing to a visitor or to someone who hasn't joined or confirmed an age", () => {
    for (const viewer of ["signed_out", "not_joined"] as const) {
      expect(see({ viewer })).toBe(false);
      expect(see({ viewer, enquired: true })).toBe(false);
      expect(report({ viewer })).toBe(false);
    }
  });

  it("closes a hidden one to everyone, the seller included, and one behind a block or a withdrawn consent to others", () => {
    for (const facts of shut) {
      expect([see({ ...facts, enquired: true }), see({ ...facts, own: true }), report({ ...facts, enquired: true })]).toEqual([false, false, false]);
    }
    for (const facts of between) {
      expect([see({ ...facts, enquired: true }), see({ ...facts, own: true })]).toEqual([false, true]);
      expect(report({ ...facts, enquired: true })).toBe(true);
    }
    expect(report({ own: true })).toBe(false);
  });
});

describe("who sees and reports an enquiry", () => {
  const see = (facts: Partial<EnquirySeen>) => canSeeEnquiry({ ...seen, asked: false, ...facts });
  const report = (facts: Partial<EnquirySeen>) => canReportEnquiry({ ...seen, asked: false, ...facts });

  it("is for the two sides alone", () => {
    expect([see({ own: true }), see({ asked: true }), see({})]).toEqual([true, true, false]);
    expect([report({ own: true }), report({ asked: true }), report({})]).toEqual([false, true, false]);
  });

  it("closes to the seller behind a block or a withdrawn consent, who can still report it", () => {
    for (const facts of between) expect([see({ ...facts, asked: true }), see({ ...facts, own: true }), report({ ...facts, asked: true })]).toEqual([false, true, true]);
    for (const facts of shut) expect([see({ ...facts, asked: true }), see({ ...facts, own: true }), report({ ...facts, asked: true })]).toEqual([false, false, false]);
    expect(see({ asked: true, viewer: "not_joined" })).toBe(false);
  });
});
