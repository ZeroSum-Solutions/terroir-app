import { expect, it } from "vitest";

import { REPORTABLE_KINDS, type ReportableKind } from "@/domains/pilot/safety/port";

import { uuid } from "../safety-test-helpers";
import { effectOf } from "./desk-words";

const effects = (action: "hide" | "restore") => Object.fromEntries(REPORTABLE_KINDS.map((kind) => [kind, effectOf(action, { item: { kind, id: uuid(1) }, about: null })])) as Record<ReportableKind, string>;

it("says who still sees what is hidden, for each kind as its lane does it", () => {
  const gone = "Nobody can see it in Terroir until a moderator brings it back, not even the person who wrote it.", kept = "Nobody but the person it belongs to can see it until a moderator brings it back.";
  const nobody = "Nobody can see it until a moderator brings it back.";
  expect(effects("hide")).toEqual({
    member_profile: kept, wine_review: kept, event_note: kept,
    listing: "Nobody can open it until a moderator brings it back. Its seller is told that it is hidden.",
    post: gone, comment: gone, message: gone, wine_price: gone, listing_enquiry: gone,
    wine_page: nobody, club_event: nobody, lesson: nobody,
    club: "Nobody can see the club or its tastings until a moderator brings it back.",
    producer_page: "Nobody but its team can see the page and its posts until a moderator brings it back.",
  });
});

it("says of whatever can be changed after a report, where the desk doesn't show it, that something else may come back", () => {
  const plain = "It is no longer hidden.", changed = `${plain} It may have been changed since it was reported, and this page shows only what was reported.`;
  expect(effects("restore")).toEqual({
    member_profile: plain, post: plain, comment: plain, message: plain, listing_enquiry: plain, wine_price: plain, wine_page: plain,
    producer_page: changed, club: changed, club_event: changed, lesson: changed, listing: changed, wine_review: changed, event_note: changed,
  });
});
