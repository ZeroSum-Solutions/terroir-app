import { describe, expect, it } from "vitest";

import { AUDIENCES, type Audience } from "@/domains/pilot/people/port";
import { canSee, type SeeFacts } from "@/domains/pilot/safety/port";

import { audienceChange, canReportComment, canSeeComment, type CommentFacts } from "./port";

const post = (facts: Partial<SeeFacts> = {}): SeeFacts =>
  ({ viewer: "member", own: false, audience: "everyone", hidden: false, deleted: false, blocked: false, withdrawn: false, follows: false, ...facts });
const comment = (facts: Partial<CommentFacts> = {}): CommentFacts =>
  ({ own: false, hidden: false, deleted: false, blocked: false, withdrawn: false, apart: false, ...facts });
const on = (audiences: readonly Audience[], rule: (audience: Audience) => boolean) => audiences.map(rule);

describe("who can see a comment", () => {
  it.each<[string, Partial<SeeFacts>]>([
    ["a visitor", { viewer: "signed_out" }], ["somebody who hasn't joined", { viewer: "not_joined" }], ["a member", {}],
    ["a follower", { follows: true }], ["the post's author", { own: true }],
  ])("is who sees the post: %s", (_who, facts) => {
    for (const audience of AUDIENCES) expect(canSeeComment(comment(), post({ ...facts, audience }))).toBe(canSee(post({ ...facts, audience })));
  });

  it("closes one's own words with the post, whoever closed it", () => {
    for (const facts of [{ blocked: true }, { hidden: true }, { withdrawn: true }, { audience: "only_me" }] as const) {
      expect(canSeeComment(comment({ own: true }), post(facts))).toBe(false);
    }
  });

  it("closes a comment that is hidden, deleted, behind a block or by somebody who is away, below any post", () => {
    for (const facts of [{ hidden: true }, { deleted: true }, { blocked: true }, { withdrawn: true }]) {
      for (const own of [true, false]) expect(canSeeComment(comment(facts), post({ own, follows: true }))).toBe(false);
    }
    expect(canSeeComment(comment({ own: true, withdrawn: true }), post())).toBe(true);
  });

  it("closes a comment to every reader while a block stands between its writer and the post's author", () => {
    for (const viewer of ["signed_out", "not_joined", "member"] as const) for (const own of [true, false]) for (const deleted of [true, false]) {
      expect(canSeeComment(comment({ apart: true }), post({ viewer, own, deleted, follows: true }))).toBe(false);
    }
    expect(canSeeComment(comment({ apart: true, own: true }), post())).toBe(false);
  });

  it("stays open below a deleted post, for those who could read that post", () => {
    expect(on(AUDIENCES, (audience) => canSeeComment(comment(), post({ audience, deleted: true })))).toEqual([true, true, false, false]);
    expect(on(AUDIENCES, (audience) => canSeeComment(comment(), post({ audience, deleted: true, viewer: "signed_out" })))).toEqual([true, false, false, false]);
    expect(canSeeComment(comment(), post({ deleted: true, hidden: true }))).toBe(false);
    expect(canSeeComment(comment(), post({ deleted: true, blocked: true }))).toBe(false);
  });
});

describe("who can report a comment", () => {
  it("looks past a block, a missing follow and a withdrawn consent, of either author, and past a deleted post", () => {
    for (const facts of [{ blocked: true }, { withdrawn: true }]) {
      expect(canReportComment(comment(facts), post())).toBe(true);
      expect(canReportComment(comment(), post(facts))).toBe(true);
    }
    expect(canReportComment(comment({ apart: true, blocked: true }), post({ own: true }))).toBe(true);
    expect(canReportComment(comment(), post({ audience: "followers" }))).toBe(true);
    expect(canReportComment(comment(), post({ deleted: true }))).toBe(true);
  });

  it("lets the author of a private post report what others wrote below it, and nobody else", () => {
    expect(canReportComment(comment(), post({ audience: "only_me", own: true }))).toBe(true);
    expect(canReportComment(comment(), post({ audience: "only_me", follows: true }))).toBe(false);
  });

  it("refuses one's own, what is hidden or gone, a hidden post, a visitor and somebody without a current age answer", () => {
    for (const facts of [{ own: true }, { hidden: true }, { deleted: true }]) expect(canReportComment(comment(facts), post())).toBe(false);
    expect(canReportComment(comment(), post({ hidden: true }))).toBe(false);
    for (const viewer of ["signed_out", "not_joined"] as const) expect(canReportComment(comment(), post({ viewer }))).toBe(false);
  });
});

describe("a change of audience", () => {
  it("is wider exactly when it lets somebody in who could not read before", () => {
    const readers: Partial<SeeFacts>[] = [{ viewer: "signed_out" }, { viewer: "not_joined" }, {}, { follows: true }, { own: true }];
    const seenBy = (audience: Audience) => readers.filter((facts) => canSee(post({ ...facts, audience })));
    for (const from of AUDIENCES) for (const to of AUDIENCES) {
      const [before, after] = [seenBy(from), seenBy(to)];
      const expected = after.some((reader) => !before.includes(reader)) ? "wider" : before.length > after.length ? "narrower" : "same";
      expect(audienceChange(from, to), `${from} to ${to}`).toBe(expected);
    }
  });
});
