import { describe, expect, it } from "vitest";

import {
  canReportClub, canSeeClub, CLUB_ACCESS, CLUB_REPORT_DAYS, clubActions, CLUBS_ADDING, CLUBS_HOURLY_ALLOWANCES, CLUBS_REFUSALS, CLUBS_VIEWS, clubsCommandSchema, clubsQuerySchema,
  clubsRequestSchema, clubsResultSchema, clubsViewAnswerSchema, foldClubText, isClubsRefusal, matchesClubsResult, personActions, standsAbove,
  type ClubFacts, type ClubsCommand, type Standing,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T = (n: number) => `2026-12-26T12:00:00.00000${n}Z`;
const words = { name: "Tuesday Tasters", about: "One region a month.\n\nBring a glass.", area: "Porto", access: "public" } as const;
const accepts = (command: unknown) => clubsCommandSchema.safeParse(command).success;

describe("commands", () => {
  it("takes every command, with or without photos", () => {
    for (const command of [
      { kind: "start_club", ...words }, { kind: "start_club", ...words, about: null, area: null, photos: { photos: [], shown: [] } },
      { kind: "save_club", clubId: uuid(1), expectedVersion: 2, ...words }, { kind: "close_club", clubId: uuid(1) },
      { kind: "join_club", clubId: uuid(1) }, { kind: "leave_club", clubId: uuid(1) },
      { kind: "admit_person", clubId: uuid(1), memberId: uuid(2), from: "none" }, { kind: "remove_person", clubId: uuid(1), memberId: uuid(2), from: "asked" },
      { kind: "set_role", clubId: uuid(1), memberId: uuid(2), role: "organiser" },
    ]) expect(accepts(command), command.kind).toBe(true);
  });

  it("refuses a name that passes for one of our labels, fakes a handle or can't be seen", () => {
    for (const name of ["", "  ", "Terroir Official", "Former member", "@anna", "\u202eevil", "\u200b", "...", "a\u0007b", "x".repeat(61)]) {
      expect(accepts({ kind: "start_club", ...words, name }), JSON.stringify(name)).toBe(false);
    }
  });

  it("keeps paragraphs, one line for the area, and refuses broken text", () => {
    expect(clubsCommandSchema.parse({ kind: "start_club", ...words, about: "  One.\n\nTwo. " })).toMatchObject({ about: "One.\n\nTwo." });
    for (const about of ["", "a\u0000b", "a\ud800b", "x".repeat(1001)]) expect(accepts({ kind: "start_club", ...words, about })).toBe(false);
    for (const area of ["", "Porto\nRua 1", "x".repeat(81)]) expect(accepts({ kind: "start_club", ...words, area })).toBe(false);
  });

  it("lets nobody say who is acting, where they stand or how many are in", () => {
    const request = { version: 1, accountId: uuid(1), operationKey: uuid(2), command: { kind: "join_club", clubId: uuid(3) } };
    expect(clubsRequestSchema.safeParse(request).success).toBe(true);
    expect(clubsRequestSchema.safeParse({ ...request, actorId: uuid(4) }).success).toBe(false);
    for (const extra of [{ memberId: uuid(4) }, { place: "organiser" }]) expect(accepts({ ...request.command, ...extra })).toBe(false);
    expect(accepts({ kind: "start_club", ...words, members: 40 })).toBe(false);
    expect(accepts({ kind: "set_role", clubId: uuid(1), memberId: uuid(2), role: "removed" })).toBe(false);
  });

  it("asks an organiser for the place that the screen showed", () => {
    const about = { clubId: uuid(1), memberId: uuid(2) };
    for (const command of [{ kind: "admit_person", ...about }, { kind: "admit_person", ...about, from: "member" }, { kind: "remove_person", ...about }, { kind: "remove_person", ...about, from: "none" }]) {
      expect(accepts(command), JSON.stringify(command)).toBe(false);
    }
  });

  it("asks for leave to act only when a command adds something, each with an allowance", () => {
    expect(Object.keys(CLUBS_ADDING)).toEqual(["start_club", "save_club", "join_club", "admit_person", "set_role"]);
    expect(new Set(Object.values(CLUBS_ADDING))).toEqual(new Set(Object.keys(CLUBS_HOURLY_ALLOWANCES)));
  });
});

describe("results", () => {
  it("proves only the request it answers", () => {
    const request = (command: ClubsCommand) => ({ version: 1 as const, accountId: uuid(1), operationKey: uuid(2), command });
    const answered = { version: 1, operationKey: uuid(2), replayed: false, outcome: "done", clubId: uuid(3) };
    const started = clubsResultSchema.parse({ ...answered, kind: "start_club", clubVersion: 1 });
    const joined = clubsResultSchema.parse({ ...answered, kind: "join_club", place: "member" });
    const admitted = clubsResultSchema.parse({ ...answered, kind: "admit_person", memberId: uuid(5), place: "invited" });
    // A new club's id is news, so only the key can match it.
    expect(matchesClubsResult(request({ kind: "start_club", ...words }), started)).toBe(true);
    expect(matchesClubsResult({ ...request({ kind: "start_club", ...words }), operationKey: uuid(9) }, started)).toBe(false);
    expect(matchesClubsResult(request({ kind: "join_club", clubId: uuid(3) }), joined)).toBe(true);
    expect(matchesClubsResult(request({ kind: "join_club", clubId: uuid(4) }), joined)).toBe(false);
    expect(matchesClubsResult(request({ kind: "leave_club", clubId: uuid(3) }), joined)).toBe(false);
    expect(matchesClubsResult(request({ kind: "admit_person", clubId: uuid(3), memberId: uuid(5), from: "none" }), admitted)).toBe(true);
    expect(matchesClubsResult(request({ kind: "admit_person", clubId: uuid(3), memberId: uuid(6), from: "none" }), admitted)).toBe(false);
  });

  it("never says that somebody was removed", () => {
    const answered = { version: 1, operationKey: uuid(2), replayed: false, outcome: "done", clubId: uuid(3), kind: "remove_person", memberId: uuid(5) };
    expect(clubsResultSchema.safeParse({ ...answered, place: "none" }).success).toBe(true);
    expect(clubsResultSchema.safeParse({ ...answered, place: "removed" }).success).toBe(false);
  });
});

describe("reads", () => {
  const card = { clubId: uuid(3), name: "Tuesday Tasters", area: null, access: "public", closed: false, members: 1 };
  const page = { ...card, about: null, photos: [], clubVersion: 1, organisers: null, me: null };
  const opens = (view: keyof typeof CLUBS_VIEWS, body: unknown) => CLUBS_VIEWS[view].safeParse(body).success;

  it("takes a query for each view and refuses an unknown list or half a word", () => {
    for (const query of [
      { view: "club", clubId: uuid(3) }, { view: "clubs" }, { view: "clubs", text: " por " }, { view: "mine", after: "x" }, { view: "people", clubId: uuid(3), list: "removed" },
    ]) expect(clubsQuerySchema.safeParse(query).success).toBe(true);
    for (const query of [
      { view: "club" }, { view: "clubs", text: "p" }, { view: "people", clubId: uuid(3), list: "blocked" }, { view: "people", clubId: uuid(3) }, { view: "mine", accountId: uuid(1) },
    ]) expect(clubsQuerySchema.safeParse(query).success).toBe(false);
  });

  it("tells a place and since when, or neither", () => {
    const me = { memberId: uuid(5), place: "none", since: null, can: ["join"] };
    expect(opens("club", { ...page, organisers: [], me })).toBe(true);
    expect(opens("club", { ...page, organisers: [], me: { ...me, since: T(1) } })).toBe(false);
    expect(opens("club", { ...page, organisers: [], me: { ...me, place: "member" } })).toBe(false);
    expect(opens("club", { ...page, organisers: [], me: { ...me, place: "removed", since: T(1) } })).toBe(false);
  });

  it("opens a page with odd stored words, and never one with an email or an account id", () => {
    expect(opens("club", page)).toBe(true);
    expect(opens("club", { ...page, name: "a\u0007b" })).toBe(true);
    const row = { person: { state: "member", memberId: uuid(5), handle: "anna", displayName: "Anna" }, place: "member", since: T(1), offered: false, can: [] };
    expect(opens("people", { rows: [row], next: null })).toBe(true);
    expect(opens("people", { rows: [{ ...row, accountId: uuid(1) }], next: null })).toBe(false);
    expect(opens("people", { rows: [{ ...row, person: { ...row.person, email: "a@example.test" } }], next: null })).toBe(false);
  });

  it("names the account that is signed in, joined or not, and nobody for a visitor", () => {
    const answer = { version: 1, accountId: null, view: "club", body: page };
    for (const accountId of [null, uuid(1)]) expect(clubsViewAnswerSchema("club").safeParse({ ...answer, accountId }).success).toBe(true);
    expect(clubsViewAnswerSchema("clubs").safeParse(answer).success).toBe(false);
  });
});

describe("rules", () => {
  const club = (facts: Partial<ClubFacts> = {}): ClubFacts => ({ access: "public", closed: false, hidden: false, ...facts });
  const at = (place: Standing["place"], organiserSince: string | null = null, offered = false): Standing => ({ place, organiserSince, offered });
  const places = ["none", "removed", "asked", "invited", "member", "organiser"] as const;

  it("opens a club to everyone unless it is private, closed or hidden", () => {
    const seenBy = (facts: Partial<ClubFacts>) => places.filter((place) => canSeeClub(club(facts), "member", place));
    expect(seenBy({ access: "public" })).toEqual(places);
    expect(seenBy({ access: "request" })).toEqual(places);
    expect(seenBy({ access: "private" })).toEqual(["invited", "member", "organiser"]);
    for (const access of CLUB_ACCESS) {
      expect(seenBy({ access, closed: true })).toEqual(["member", "organiser"]);
      expect(seenBy({ access, hidden: true })).toEqual([]);
    }
  });

  it("shows a private club to nobody without a current age answer, and a visitor only what everyone may see", () => {
    for (const viewer of ["signed_out", "not_joined"] as const) {
      expect(CLUB_ACCESS.filter((access) => canSeeClub(club({ access }), viewer, "none"))).toEqual(["public", "request"]);
      for (const place of places) expect(canSeeClub(club({ access: "private" }), viewer, place)).toBe(false);
    }
  });

  it("lets those report a club who see it, and for 30 days those whom somebody else shut out", () => {
    const may = (facts: Partial<ClubFacts>, place: Standing["place"], days: number | null = null) => canReportClub(club(facts), "member", place, days);
    expect([may({}, "none"), may({ access: "private" }, "invited"), may({ access: "private" }, "none")]).toEqual([true, true, false]);
    expect([0, CLUB_REPORT_DAYS - 0.1, CLUB_REPORT_DAYS].map((days) => may({ access: "private" }, "removed", days))).toEqual([true, true, false]);
    expect(may({ access: "private", closed: true }, "none", 1)).toBe(true);
    expect(may({ hidden: true }, "member", 1)).toBe(false);
    for (const viewer of ["signed_out", "not_joined"] as const) expect(canReportClub(club(), viewer, "none", 1)).toBe(false);
  });

  it("finds a name whatever the accents and capitals", () => {
    expect(["M\u00e9doc", "ME\u0301DOC", "medoc"].map(foldClubText)).toEqual(["medoc", "medoc", "medoc"]);
    expect(foldClubText("\u0301\u0301")).toBe("");
    // What `fold_text` in the database makes of these, so a name is found in the same way everywhere.
    expect(["Stra\u00dfe", "C\u0152UR", "\u00c6r\u00f8", "\u0141\u00f3d\u017a"].map(foldClubText)).toEqual(["strasse", "coeur", "aero", "lodz"]);
  });

  it("offers each person what they can do, and the same nothing to someone removed and someone blocked", () => {
    const can = (facts: Partial<ClubFacts>, me: Standing, more = {}) => clubActions(club(facts), me, { apart: false, onlyOrganiser: false, first: false, ...more });
    expect(can({}, at("none"))).toEqual(["join"]);
    expect(can({ access: "request" }, at("none"))).toEqual(["ask"]);
    expect(can({ access: "request" }, at("asked"))).toEqual(["leave"]);
    expect(can({}, at("asked"))).toEqual(["join", "leave"]);
    for (const access of CLUB_ACCESS) {
      expect(can({ access }, at("invited"))).toEqual(["join", "leave"]);
      expect(can({ access }, at("member"))).toEqual(["leave"]);
      expect(can({ access }, at("removed"))).toEqual([]);
      expect(can({ access }, at("none"), { apart: true })).toEqual([]);
      expect(can({ access, closed: true }, at("organiser", T(1)), { onlyOrganiser: true, first: true })).toEqual(["leave"]);
    }
    expect(can({}, at("organiser", T(2)))).toEqual(["edit", "invite", "leave"]);
    expect(can({}, at("organiser", T(1)), { onlyOrganiser: true, first: true })).toEqual(["edit", "invite", "close"]);
    expect(can({}, at("member", null, true))).toEqual(["take_role", "refuse_role", "leave"]);
    // Where a moderator hid the club, only what takes something back.
    expect(can({ hidden: true }, at("none"))).toEqual([]);
    expect(can({ hidden: true }, at("member", null, true))).toEqual(["refuse_role", "leave"]);
    expect(can({ hidden: true }, at("organiser", T(1)), { onlyOrganiser: true, first: true })).toEqual(["close"]);
  });

  it("puts the earlier organiser above the later one, and everyone else below both", () => {
    expect(standsAbove(at("organiser", T(1)), at("organiser", T(2)))).toBe(true);
    expect(standsAbove(at("organiser", T(2)), at("organiser", T(1)))).toBe(false);
    expect(standsAbove(at("organiser", T(2)), at("organiser", T(2)))).toBe(false);
    expect(standsAbove(at("organiser", T(2)), at("member"))).toBe(true);
    expect(standsAbove(at("member"), at("none"))).toBe(false);
  });

  it("lets only an organiser act on others, never on one who was there first", () => {
    const on = (me: Standing, them: Standing, more = {}, facts = {}) => personActions(club(facts), me, them, { isMe: false, onlyOrganiser: false, ...more });
    const [first, later] = [at("organiser", T(1)), at("organiser", T(2))];
    expect(on(first, at("asked"))).toEqual(["admit", "remove"]);
    expect(on(first, at("invited"))).toEqual(["remove"]);
    expect(on(first, at("member"))).toEqual(["make_organiser", "remove"]);
    expect(on(first, at("member", null, true))).toEqual(["make_member", "remove"]);
    expect(on(first, at("removed"))).toEqual(["admit"]);
    expect(on(first, later)).toEqual(["make_member", "remove"]);
    expect(on(later, first)).toEqual([]);
    expect(on(later, later, { isMe: true })).toEqual(["make_member"]);
    expect(on(first, first, { isMe: true, onlyOrganiser: true })).toEqual([]);
    for (const place of ["none", "asked", "invited", "member", "removed"] as const) expect(on(at(place), at("asked"))).toEqual([]);
    expect(on(first, later, {}, { closed: true })).toEqual([]);
  });
});

describe("refusals", () => {
  it("has plain words for each, and none names a block or a removal", () => {
    for (const [code, { status, message }] of Object.entries(CLUBS_REFUSALS)) {
      expect(isClubsRefusal(code)).toBe(true);
      expect(status).toBeGreaterThanOrEqual(400);
      expect(message).toMatch(/^[A-Z].*\.$/);
      expect(message.toLowerCase()).not.toMatch(/block|put out|kept out|remov/);
    }
    expect(isClubsRefusal("toString")).toBe(false);
  });
});
