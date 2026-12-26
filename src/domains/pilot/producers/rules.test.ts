import { describe, expect, it } from "vitest";

import { mayAct, mayChange, PAGE_ACTS, pageActRefusal, type PageActFacts } from "./port";

const facts = (more: Partial<PageActFacts>): PageActFacts => ({ page: "visible", switchedOn: true, role: "manager", act: "announce", ...more });

describe("who may act for a page", () => {
  it("gives a manager everything, a writer what is said as the page, and nobody else anything", () => {
    expect(Object.fromEntries(PAGE_ACTS.map((act) => [act, [mayAct("manager", act), mayAct("writer", act), mayAct(null, act)]]))).toEqual({
      edit: [true, false, false], team: [true, false, false], invite: [true, false, false],
      announce: [true, true, false], message: [true, true, false], teach: [true, true, false],
    });
  });

  it("answers for a hidden page as for a missing one, except to its team", () => {
    for (const act of PAGE_ACTS) {
      expect(pageActRefusal(facts({ act, page: "missing", role: null }))).toBe("PRODUCER_NOT_FOUND");
      expect(pageActRefusal(facts({ act, page: "hidden", role: null }))).toBe("PRODUCER_NOT_FOUND");
      expect(pageActRefusal(facts({ act, role: null }))).toBe("PRODUCER_NOT_ON_TEAM");
    }
  });

  it("leaves only cleaning up on a hidden page, for managers", () => {
    const answers = (role: "manager" | "writer") => Object.fromEntries(PAGE_ACTS.map((act) => [act, pageActRefusal(facts({ act, role, page: "hidden" }))]));
    const [hidden, managers] = ["PRODUCER_HIDDEN", "PRODUCER_MANAGERS_ONLY"];
    expect(answers("manager")).toEqual({ edit: null, team: null, invite: hidden, announce: hidden, message: hidden, teach: hidden });
    expect(answers("writer")).toEqual({ edit: managers, team: managers, invite: managers, announce: hidden, message: hidden, teach: hidden });
  });

  it("stops every act while the switch is off, and tells it only to who could act", () => {
    for (const act of PAGE_ACTS) {
      expect(pageActRefusal(facts({ act }))).toBeNull();
      expect(pageActRefusal(facts({ act, switchedOn: false }))).toBe("SAFETY_NOT_OPEN");
      expect(pageActRefusal(facts({ act, switchedOn: false, role: null }))).toBe("PRODUCER_NOT_ON_TEAM");
    }
    expect(pageActRefusal(facts({ act: "edit", switchedOn: false, role: "writer" }))).toBe("PRODUCER_MANAGERS_ONLY");
    expect(pageActRefusal(facts({ act: "announce", switchedOn: false, page: "hidden" }))).toBe("PRODUCER_HIDDEN");
  });
});

describe("who may change what a page wrote", () => {
  const cases = (["post", "lesson"] as const).flatMap((item) => (["change", "delete"] as const).map((act) => ({ item, act })));

  it("is its writer and any manager, but a post is changed by its writer alone", () => {
    const answers = cases.map((one) => [`${one.act} a ${one.item}`, (["manager", "writer", null] as const).map((role) => [true, false].map((wroteIt) => mayChange({ ...one, role, wroteIt, sameTeam: true })))]);
    const [theirs, managed, none] = [[true, false], [true, true], [false, false]];
    expect(Object.fromEntries(answers)).toEqual({
      "change a post": [theirs, theirs, none], "delete a post": [managed, theirs, none], "change a lesson": [managed, theirs, none], "delete a lesson": [managed, theirs, none],
    });
  });

  it("is nobody of a later team, not even somebody who was on both", () => {
    for (const one of cases) for (const role of ["manager", "writer"] as const) for (const wroteIt of [true, false]) expect(mayChange({ ...one, role, wroteIt, sameTeam: false })).toBe(false);
  });
});
