import { beforeEach, describe, expect, it } from "vitest";

import { createPeopleWorld, type PeopleWorld } from "./fake";
import {
  AGE_RULE, FIND_LIMIT, MEMBER_CONSENT, MEMBER_DATA_REGION, NEW_PROFILE_AUDIENCE, PAGE_LIMIT, PERSONAL_WORKSPACE_NAME,
  accountCreatedSchema, followListSchema, foundPeopleSchema, memberAnswerSchema, memberRecordsSchema, myMembershipSchema, personPageSchema,
  type Audience, type FollowList, type MemberAnswer, type MemberCommand, type PeopleQuery, type PeopleRefusalCode,
} from "./port";

type Kind = MemberCommand["kind"];
type Body<K extends Kind = Kind> = K extends Kind ? Omit<Extract<MemberCommand, { kind: K }>, "version" | "accountId" | "operationKey"> : never;
type Account = Parameters<PeopleWorld["addAccount"]>[0];

const PASSWORD = "an invented password";
const age: Body<"confirm_age">["age"] = { oldEnough: true, ruleVersion: AGE_RULE.version, country: "ES" };
const consent: Body<"set_consent">["consent"] = { agreed: true, version: MEMBER_CONSENT.version };
const [tooYoung, disagrees] = [{ ...age, oldEnough: false }, { ...consent, agreed: false }];
const nobody = "00000000-0000-4000-8000-000000000000";
const PAGES = {
  me: myMembershipSchema, person: personPageSchema, find: foundPeopleSchema, records: memberRecordsSchema,
  followers: followListSchema, following: followListSchema, requests: followListSchema,
};

/** One account's hands on the port. Every answer must fit its schema. A refusal is thrown as its code. */
function hands(world: PeopleWorld, accountId: string | null) {
  const port = world.reader(accountId);
  return {
    accountId: accountId ?? nobody,
    async run<K extends Kind>(body: Body<K> & { kind: K }, operationKey: string = crypto.randomUUID()) {
      const result = await port.run({ version: 1, accountId: accountId ?? nobody, operationKey, ...body } as unknown as Extract<MemberCommand, { kind: K }>);
      if (!result.ok) throw new Error(result.code);
      expect(memberAnswerSchema.parse(result.value).kind).toBe(body.kind);
      return result.value;
    },
    async read<V extends PeopleQuery["view"]>(query: Extract<PeopleQuery, { view: V }>) {
      const result = await port.read(query);
      if (!result.ok) throw new Error(result.code);
      PAGES[query.view].parse(result.value);
      return result.value;
    },
  };
}
type Hands = ReturnType<typeof hands>;
type Member = Hands & { memberId: string; tenantId: string; handle: string };

const refused = (work: Promise<unknown>, code: PeopleRefusalCode) => expect(work).rejects.toThrow(new Error(code));

/** A world for each test and short ways to act in it. Handles and emails are new every time, because a database keeps them. */
function stage(createWorld: () => PeopleWorld | Promise<PeopleWorld>) {
  let world: PeopleWorld;
  let tag = "";
  beforeEach(async () => {
    world = await createWorld();
    tag = `tm${crypto.randomUUID().slice(0, 8)}_`;
  });
  const own = (handle: string) => `${tag}${handle}`;
  const plain = (handle: string) => handle.replace(tag, "");
  const mail = (name: string) => `${tag}${name}@example.test`;
  const details = (handle: string) => ({ handle: own(handle), displayName: `Name of ${handle}`, age, consent });
  const someone = async (account: Account = {}) => hands(world, await world.addAccount({ password: PASSWORD, ...account }));
  /** Saves on the version that is there, and keeps what the change leaves out. */
  async function save(by: Hands, change: { displayName?: string; audience?: Audience }) {
    const me = await by.read({ view: "me" });
    if (me.state !== "joined") throw new Error("PEOPLE_NOT_JOINED");
    const { displayName, audience, profileVersion } = me.profile;
    return by.run({ kind: "save_profile", expectedVersion: profileVersion, displayName, audience, ...change });
  }
  async function member(handle: string, audience: Audience = NEW_PROFILE_AUDIENCE, account: Account = {}): Promise<Member> {
    const one = await someone(account);
    const { profile, tenantId } = await one.run({ kind: "join", ...details(handle) });
    if (audience !== profile.audience) await save(one, { audience });
    return { ...one, memberId: profile.memberId, tenantId, handle };
  }
  return {
    own, plain, mail, details, someone, save, member,
    world: () => world,
    middle: (text: string) => `${tag.slice(1)}${text}`,
    visitor: () => hands(world, null),
    page: (by: Hands, of: { memberId: string }) => by.read({ view: "person", id: of.memberId }),
    found: async (by: Hands, handle: string) => (await by.read({ view: "find", handle: own(handle) })).people.map((person) => plain(person.handle)),
    withdraw: (by: Hands) => by.run({ kind: "set_consent", consent: disagrees }),
    close: (by: Hands) => by.run({ kind: "delete_account", currentPassword: PASSWORD }),
    follow: (from: Hands, to: { memberId: string }) => from.run({ kind: "follow", memberId: to.memberId }),
    answer: (by: Hands, from: { memberId: string }, accept: boolean) => by.run({ kind: "answer_follow", memberId: from.memberId, accept }),
    names: async (by: Hands, view: FollowList["view"]) =>
      (await by.read({ view })).people.map(({ person }) => (person.state === "member" ? plain(person.handle) : person.state)),
  };
}

/** Sends each command twice, then all of them again at the end, and expects the first answer and one effect. */
async function repeats(steps: [Hands, Body, Body][]): Promise<void> {
  const again: (() => Promise<void>)[] = [];
  for (const [by, body, other] of steps) {
    const key = crypto.randomUUID();
    const first: MemberAnswer = await by.run(body, key);
    expect(first.replayed, body.kind).toBe(false);
    const repeat = async () => expect(await by.run(body, key), body.kind).toEqual({ ...first, replayed: true });
    await repeat();
    await refused(by.run(other, key), "PEOPLE_KEY_CONFLICT");
    again.unshift(repeat);
  }
  for (const repeat of again) await repeat();
}

/**
 * The rules of `port.ts` that need only the People migrations. The real adapter's live test runs the same ones on the local
 * database. They ask for nothing that the port leaves open.
 */
function membershipRules(createWorld: () => PeopleWorld | Promise<PeopleWorld>) {
  const { world, own, mail, middle, details, someone, member, save, visitor, page, found, withdraw, close } = stage(createWorld);

  describe("joining", () => {
    it("gives one followers-only profile and one workspace, also when two forms arrive at once", async () => {
      const one = await someone();
      expect(await one.read({ view: "me" })).toEqual({ version: 1, view: "me", state: "not_joined", accountId: one.accountId, marked: false });
      const [first, second] = await Promise.all([one.run({ kind: "join", ...details("vera") }), one.run({ kind: "join", ...details("vera_2") })]);
      expect([first.outcome, second.outcome].sort()).toEqual(["already_joined", "joined"]);
      expect([second.profile, second.tenantId]).toEqual([first.profile, first.tenantId]);
      expect(first.profile.audience).toBe("followers");
      expect(await one.read({ view: "me" })).toMatchObject({
        state: "joined", marked: false, tenantId: first.tenantId, profile: first.profile, ageConfirmed: true, consent: "given",
      });
      // The form that lost took nothing: its handle is still free.
      await member(first.profile.handle === own("vera") ? "vera_2" : "vera");
    });

    it("answers a double tap once: the second is a repeat of the first", async () => {
      const one = await someone();
      const key = crypto.randomUUID();
      const both = await Promise.all([1, 2].map(() => one.run({ kind: "join", ...details("vera") }, key)));
      expect(both.map((answer) => [answer.replayed, answer.outcome]).sort()).toEqual([[false, "joined"], [true, "joined"]]);
    });

    it("tells a joined person so before it looks at the form, and saves nothing from it", async () => {
      const vera = await member("vera");
      await withdraw(vera);
      const before = await vera.read({ view: "records" });
      const forms = [details("vera"), details("vera_2"), { ...details("vera_2"), handle: "admin", age: { ...tooYoung, ruleVersion: "age-0" } }];
      for (const form of forms) {
        expect(await vera.run({ kind: "join", ...form })).toMatchObject({ outcome: "already_joined", profile: { handle: own("vera"), displayName: "Name of vera" } });
      }
      expect({ ...(await vera.read({ view: "records" })), readAt: before.readAt }).toEqual(before);
    });

    it("refuses the versions, then the two answers, then the handle, and keeps nothing", async () => {
      await member("taken");
      const one = await someone();
      const form = { kind: "join" as const, displayName: "One", handle: own("taken") };
      await refused(one.run({ ...form, age: { ...tooYoung, ruleVersion: "age-0" }, consent }), "PEOPLE_RULES_CHANGED");
      await refused(one.run({ ...form, age, consent: { ...disagrees, version: "terms-0" } }), "PEOPLE_RULES_CHANGED");
      await refused(one.run({ ...form, age: tooYoung, consent }), "PEOPLE_AGE_NEEDED");
      await refused(one.run({ ...form, age, consent: disagrees }), "PEOPLE_CONSENT_NEEDED");
      await refused(one.run({ ...form, age, consent: disagrees, handle: "admin" }), "PEOPLE_CONSENT_NEEDED");
      await refused(one.run({ ...form, age, consent, handle: "admin" }), "PEOPLE_HANDLE_RESERVED");
      await refused(one.run({ ...form, age, consent }), "PEOPLE_HANDLE_TAKEN");
      expect(await one.read({ view: "me" })).toMatchObject({ state: "not_joined" });
      expect(await one.read({ view: "records" })).toMatchObject({ closedProfiles: [], ageConfirmations: [], consents: [] });
    });

    it("answers a new account the same way for a used email and for a taken handle", async () => {
      await member("taken", "followers", { email: mail("used") });
      const old = await someone({ email: mail("old") });
      const create = { version: 1 as const, kind: "create_account" as const, password: "another password", ...details("vera") };
      const next = { ok: true, value: accountCreatedSchema.parse({ version: 1, kind: "create_account", next: "sign_in" }) };
      expect(await world().door().createAccount({ ...create, email: mail("new"), handle: own("taken") })).toEqual(next);
      for (const name of ["used", "old", "new"]) {
        expect(await world().door().createAccount({ ...create, email: mail(name), password: "a third password" })).toEqual(next);
        expect(await world().signIn(mail(name), "a third password"), name).toBeNull();
      }
      // An account that was here before is not joined and not marked, and the handle is still free.
      expect(await old.read({ view: "me" })).toMatchObject({ state: "not_joined", marked: false });
      expect(await world().door().createAccount({ ...create, email: mail("vera") })).toEqual(next);
      const vera = hands(world(), await world().signIn(mail("vera"), "another password"));
      expect(await vera.read({ view: "me" })).toMatchObject({ state: "joined", marked: true, profile: { handle: own("vera"), audience: "followers" } });
      // The one whose handle was taken signs in and finishes. Joining made this account, so leaving deletes it.
      const half = hands(world(), await world().signIn(mail("new"), "another password"));
      expect(await half.read({ view: "me" })).toMatchObject({ state: "not_joined", marked: true });
      expect(await half.run({ kind: "join", ...details("free") })).toMatchObject({ outcome: "joined" });
      expect(await half.run({ kind: "delete_account", currentPassword: "another password" })).toMatchObject({ outcome: "account_deleted" });
    });

    it("makes no account when the form is refused, and a used email changes no refusal", async () => {
      await someone({ email: mail("used") });
      const create = { version: 1 as const, kind: "create_account" as const, email: mail("vera"), password: PASSWORD, ...details("vera") };
      const refusals: [Partial<typeof create>, PeopleRefusalCode][] = [
        [{ password: "short" }, "PEOPLE_REQUEST_INVALID"], [{ age: tooYoung }, "PEOPLE_AGE_NEEDED"], [{ consent: disagrees }, "PEOPLE_CONSENT_NEEDED"],
        [{ handle: "admin" }, "PEOPLE_HANDLE_RESERVED"], [{ age: { ...age, ruleVersion: "age-0" } }, "PEOPLE_RULES_CHANGED"],
        [{ consent: { ...consent, version: "terms-0" } }, "PEOPLE_RULES_CHANGED"],
      ];
      for (const [change, code] of refusals) for (const email of [create.email, mail("used")]) {
        expect(await world().door().createAccount({ ...create, email, ...change })).toEqual({ ok: false, code });
      }
      expect(await world().signIn(create.email, PASSWORD)).toBeNull();
    });
  });

  describe("keys and accounts", () => {
    it("answers a repeated command as the first time and does it once", async () => {
      const [vera, joiner] = [await member("vera"), await someone()];
      const { profile } = await save(vera, {});
      const change = { kind: "save_profile" as const, expectedVersion: profile.profileVersion, displayName: "New" };
      await world().outdate(vera.accountId, "age");
      await repeats([
        [vera, { kind: "confirm_age", age }, { kind: "confirm_age", age: { ...age, country: "FR" } }],
        [vera, { ...change, audience: "everyone" }, { ...change, audience: "members" }],
        [vera, { kind: "set_consent", consent: disagrees }, { kind: "set_consent", consent }],
      ]);
      const { ageConfirmations, consents, membership } = await vera.read({ view: "records" });
      expect([ageConfirmations.length, consents.length]).toEqual([3, 2]);
      expect(membership).toMatchObject({ profile: { displayName: "New", audience: "everyone" } });
      await repeats([[joiner, { kind: "join", ...details("joiner") }, { kind: "join", ...details("other") }]]);
      // The first answer, also when the profile has changed since.
      const [again, key] = [await someone(), crypto.randomUUID()];
      const first = await again.run({ kind: "join", ...details("again") }, key);
      await save(again, { displayName: "Renamed", audience: "members" });
      expect(await again.run({ kind: "join", ...details("again") }, key)).toEqual({ ...first, replayed: true });
      await repeats([[joiner, { kind: "delete_account", currentPassword: PASSWORD }, { kind: "confirm_age", age }]]);
    });

    it("keeps nothing for a refused command, and one person's key means nothing to another", async () => {
      const [vera, ben] = [await member("vera"), await member("ben")];
      const key = crypto.randomUUID();
      await refused(vera.run({ kind: "confirm_age", age: tooYoung }, key), "PEOPLE_AGE_NEEDED");
      expect(await vera.run({ kind: "confirm_age", age }, key)).toMatchObject({ replayed: false });
      expect(await ben.run({ kind: "confirm_age", age }, key)).toMatchObject({ replayed: false });
    });

    it("refuses what is malformed, and everyone who is signed out or has not joined", async () => {
      const vera = await member("vera", "everyone");
      await refused(vera.run({ kind: "confirm_age", age: { ...age, country: "Spain" } }), "PEOPLE_REQUEST_INVALID");
      await refused(vera.read({ view: "find", handle: "v" }), "PEOPLE_REQUEST_INVALID");
      const stranger = await someone();
      const bodies: Body[] = [
        { kind: "confirm_age", age }, { kind: "set_consent", consent }, { kind: "save_profile", expectedVersion: 1, displayName: "New", audience: "only_me" },
      ];
      for (const query of [{ view: "me" }, { view: "records" }, { view: "find", handle: own("vera") }] as const) await refused(visitor().read(query), "SETUP_AUTH_REQUIRED");
      for (const body of bodies) {
        await refused(visitor().run(body), "SETUP_AUTH_REQUIRED");
        await refused(stranger.run(body), "PEOPLE_NOT_JOINED");
      }
      await refused(found(stranger, "vera"), "PEOPLE_NOT_JOINED");
    });
  });

  describe("age and consent", () => {
    it("stops looking people up and changing a profile until an old age answer is given again", async () => {
      const [vera, ben] = [await member("vera", "everyone"), await member("ben", "members")];
      await world().outdate(vera.accountId, "age");
      expect(await vera.read({ view: "me" })).toMatchObject({ state: "joined", ageConfirmed: false, consent: "given" });
      for (const who of [ben, { memberId: nobody }]) await refused(page(vera, who), "PEOPLE_AGE_NEEDED");
      await refused(found(vera, "ben"), "PEOPLE_AGE_NEEDED");
      await refused(save(vera, { displayName: "New", audience: "only_me" }), "PEOPLE_AGE_NEEDED");
      expect(await page(vera, vera)).toMatchObject({ detail: "full", isMe: true });
      // Showing the same name to fewer people is never refused. Going back is.
      expect(await save(vera, { audience: "members" })).toMatchObject({ outcome: "saved" });
      expect(await save(vera, { audience: "followers" })).toMatchObject({ outcome: "saved" });
      await refused(save(vera, { audience: "members" }), "PEOPLE_AGE_NEEDED");
      // What is stored already changes nothing, so nothing is asked for it, for age or for consent.
      const now = expect.objectContaining({ audience: "followers", profileVersion: 4 }) as object;
      expect(await save(vera, {})).toMatchObject({ outcome: "unchanged", profile: now });
      await world().outdate(vera.accountId, "consent");
      expect(await save(vera, {})).toMatchObject({ outcome: "unchanged", profile: now });
      expect(await vera.run({ kind: "set_consent", consent })).toMatchObject({ outcome: "saved" });
      await refused(vera.run({ kind: "confirm_age", age: { ...age, ruleVersion: "age-0" } }), "PEOPLE_RULES_CHANGED");
      await refused(vera.run({ kind: "confirm_age", age: tooYoung }), "PEOPLE_AGE_NEEDED");
      expect(await vera.read({ view: "me" })).toMatchObject({ ageConfirmed: false });
      expect(await vera.run({ kind: "confirm_age", age: { ...age, country: "FR" } })).toMatchObject({ ruleVersion: AGE_RULE.version, country: "FR" });
      expect(await page(vera, ben)).toMatchObject({ detail: "full" });
      // A later "no" is refused and leaves the earlier "yes".
      await refused(vera.run({ kind: "confirm_age", age: tooYoung }), "PEOPLE_AGE_NEEDED");
      expect(await vera.read({ view: "me" })).toMatchObject({ ageConfirmed: true });
      expect((await vera.read({ view: "records" })).ageConfirmations.map((row) => [row.country, row.dataRegion])).toEqual(
        ["ES", "ES", "FR"].map((country) => [country, MEMBER_DATA_REGION]),
      );
    });

    it("hides a person who withdraws consent from everyone but themselves, until they agree again", async () => {
      const [vera, ben] = [await member("vera", "everyone"), await member("ben", "members")];
      const withdrawn = { agreed: false, version: MEMBER_CONSENT.version };
      expect(await vera.run({ kind: "set_consent", consent: { agreed: false, version: "terms-9" } })).toMatchObject({ outcome: "saved", consent: withdrawn });
      expect(await withdraw(vera)).toMatchObject({ outcome: "unchanged", consent: withdrawn });
      expect(await vera.read({ view: "me" })).toMatchObject({ consent: "withdrawn", ageConfirmed: true });
      for (const reader of [ben, visitor()]) await refused(page(reader, vera), "PEOPLE_NOT_FOUND");
      expect(await found(ben, "vera")).toEqual([]);
      // They still read, and see their own name. They share nothing new.
      expect(await page(vera, vera)).toMatchObject({ person: { displayName: "Name of vera" } });
      expect(await page(vera, ben)).toMatchObject({ detail: "full" });
      expect(await found(vera, "ben")).toEqual(["ben"]);
      await refused(save(vera, { displayName: "New" }), "PEOPLE_CONSENT_NEEDED");
      expect(await save(vera, { audience: "members" })).toMatchObject({ outcome: "saved" });
      await refused(vera.run({ kind: "set_consent", consent: { agreed: true, version: "terms-9" } }), "PEOPLE_RULES_CHANGED");
      expect(await vera.run({ kind: "set_consent", consent })).toMatchObject({ outcome: "saved", consent });
      expect(await vera.run({ kind: "set_consent", consent })).toMatchObject({ outcome: "unchanged", consent });
      expect(await page(ben, vera)).toMatchObject({ detail: "full" });
      expect((await vera.read({ view: "records" })).consents.map((row) => row.agreed)).toEqual([true, false, true]);
    });

    it("names the terms last agreed to in a withdrawal, and takes a yes to new terms", async () => {
      const [vera, ben] = [await member("vera"), await member("ben")];
      for (const one of [vera, ben]) await world().outdate(one.accountId, "consent");
      expect(await vera.read({ view: "me" })).toMatchObject({ consent: "outdated" });
      await refused(save(vera, { displayName: "New" }), "PEOPLE_CONSENT_NEEDED");
      const { consent: taken } = await withdraw(vera);
      expect(taken.version).not.toBe(MEMBER_CONSENT.version);
      expect(await vera.read({ view: "me" })).toMatchObject({ consent: "withdrawn" });
      await refused(page(ben, vera), "PEOPLE_NOT_FOUND");
      expect((await vera.read({ view: "records" })).consents.map((row) => [row.agreed, row.version])).toEqual([
        [true, MEMBER_CONSENT.version], [true, taken.version], [false, taken.version],
      ]);
      expect(await ben.run({ kind: "set_consent", consent })).toMatchObject({ outcome: "saved", consent });
      expect(await ben.read({ view: "me" })).toMatchObject({ consent: "given" });
    });

    it("takes either answer while the other is missing", async () => {
      const vera = await member("vera");
      await world().outdate(vera.accountId, "age");
      await withdraw(vera);
      await refused(save(vera, { displayName: "New" }), "PEOPLE_AGE_NEEDED");
      await vera.run({ kind: "set_consent", consent });
      await withdraw(vera);
      await vera.run({ kind: "confirm_age", age });
      expect(await vera.read({ view: "me" })).toMatchObject({ ageConfirmed: true, consent: "withdrawn" });
    });

    it.each(["age", "consent"] as const)("hides nothing for an old %s answer", async (what) => {
      const [vera, ben] = [await member("vera", "everyone"), await member("ben")];
      await world().outdate(vera.accountId, what);
      expect(await page(visitor(), vera)).toMatchObject({ detail: "full" });
      expect(await page(ben, vera)).toMatchObject({ detail: "full" });
      expect(await found(ben, "ver")).toEqual(["vera"]);
      if (what === "consent") {
        expect(await page(vera, ben)).toMatchObject({ detail: "name_only" });
        expect(await found(vera, "ben")).toEqual(["ben"]);
        expect(await save(vera, { audience: "only_me" })).toMatchObject({ outcome: "saved" });
      }
    });
  });

  describe("profiles", () => {
    it("saves on the version it was read at, and says when nothing changed", async () => {
      const vera = await member("vera");
      const { profile: first } = await save(vera, {});
      const saved = await vera.run({ kind: "save_profile", expectedVersion: first.profileVersion, displayName: "New name", audience: "members" });
      expect(saved).toMatchObject({ outcome: "saved", profile: { ...first, displayName: "New name", audience: "members", profileVersion: expect.any(Number) } });
      expect(saved.profile.profileVersion).toBeGreaterThan(first.profileVersion);
      const late = { kind: "save_profile" as const, expectedVersion: first.profileVersion, displayName: "Late", audience: "everyone" as const };
      await refused(vera.run(late), "PEOPLE_PROFILE_STALE");
      expect(await save(vera, {})).toMatchObject({ outcome: "unchanged", profile: saved.profile });
      expect(await save(vera, { displayName: "Only the name" })).toMatchObject({ outcome: "saved", profile: { displayName: "Only the name", audience: "members" } });
    });

    it("shows a profile to the right readers for each audience", async () => {
      const [vera, ben] = [await member("vera"), await member("ben")];
      const person = { state: "member", memberId: vera.memberId, handle: own("vera"), displayName: "Name of vera" };
      const expected = { everyone: ["full", "full"], members: [null, "full"], followers: [null, "name_only"], only_me: [null, null] } as const;
      for (const [audience, [toVisitor, toMember]] of Object.entries(expected)) {
        await save(vera, { audience: audience as Audience });
        for (const [reader, detail, relation] of [[visitor(), toVisitor, null], [ben, toMember, { iFollow: "no", followsMe: "no" }]] as const) {
          if (detail === null) await refused(page(reader, vera), "PEOPLE_NOT_FOUND");
          else expect(await page(reader, vera), audience).toEqual({ version: 1, view: "person", detail, isMe: false, person, relation });
        }
        expect(await page(vera, vera)).toEqual({ version: 1, view: "person", detail: "full", isMe: true, person, relation: null });
      }
    });

    it("finds a whole handle, and only open profiles by the start of one", async () => {
      const [vera, ben] = [await member("vera", "followers"), await member("ben")];
      for (const [handle, audience] of [["vera_open", "everyone"], ["vera_not", "only_me"]] as const) await member(handle, audience);
      const inside = await member("vera_in", "members");
      expect((await found(ben, "vera")).sort()).toEqual(["vera", "vera_in", "vera_open"]);
      expect((await found(ben, "ver")).sort()).toEqual(["vera_in", "vera_open"]);
      expect(await found(ben, "vera_not")).toEqual([]);
      expect((await ben.read({ view: "find", handle: own("vera_in") })).people).toEqual([(await page(ben, inside)).person]);
      expect(await ben.read({ view: "find", handle: middle("ver") })).toMatchObject({ people: [] });
      // An underscore is a letter here and not a wildcard.
      expect(await found(ben, "ver_")).toEqual([]);
      // Their own profile follows the same rules.
      expect(await found(vera, "vera")).toContain("vera");
      expect(await found(vera, "ver")).not.toContain("vera");
    });

    it("never loses a whole handle behind the limit", async () => {
      const ben = await member("ben");
      for (let n = 0; n < FIND_LIMIT; n += 1) await member(`dora${n}`, "everyone");
      await member("dora");
      const many = await found(ben, "dora");
      expect(many).toHaveLength(FIND_LIMIT);
      expect(many).toContain("dora");
    }, 60_000);

    it("gives one answer for everyone who can't be found", async () => {
      const ben = await member("ben");
      const [secret, withdrawn, closed] = [await member("secret", "only_me"), await member("withdrawn", "everyone"), await member("closed", "everyone")];
      await withdraw(withdrawn);
      await close(closed);
      for (const person of [secret, withdrawn, closed, { ...ben, memberId: nobody, handle: "nobody" }]) {
        for (const reader of [ben, visitor()]) await refused(page(reader, person), "PEOPLE_NOT_FOUND");
        expect(await found(ben, person.handle), person.handle).toEqual([]);
      }
      for (const person of [secret, withdrawn]) expect(await found(person, person.handle)).toEqual([]);
    });
  });

  describe("leaving", () => {
    it("deletes the account that joining made, and nobody gets its handle", async () => {
      const vera = await member("vera", "everyone", { marked: true, email: mail("vera") });
      expect(await close(vera)).toMatchObject({ outcome: "account_deleted" });
      expect(await world().signIn(mail("vera"), PASSWORD)).toBeNull();
      await expect(vera.read({ view: "me" })).rejects.toThrow(/^SETUP_(AUTH_REQUIRED|ACTOR_DISABLED)$/);
      await refused(member("vera"), "PEOPLE_HANDLE_TAKEN");
    });

    it("closes only the membership of an account that was here before, and joining again makes a new person", async () => {
      const vera = await member("vera", "everyone", { restaurant: true, email: mail("vera") });
      const [saved, closing] = [crypto.randomUUID(), crypto.randomUUID()];
      await world().outdate(vera.accountId, "age");
      await vera.run({ kind: "confirm_age", age: { ...age, country: "FR" } }, saved);
      await withdraw(vera);
      const first = await vera.run({ kind: "delete_account", currentPassword: PASSWORD }, closing);
      expect(first).toMatchObject({ outcome: "membership_closed" });
      expect(await vera.run({ kind: "delete_account", currentPassword: PASSWORD }, closing)).toEqual({ ...first, replayed: true });
      expect(await world().signIn(mail("vera"), PASSWORD)).toBe(vera.accountId);
      expect(await vera.read({ view: "me" })).toMatchObject({ state: "not_joined" });
      await refused(close(vera), "PEOPLE_NOT_JOINED");
      // The stored answers of the other keys are gone.
      await refused(vera.run({ kind: "confirm_age", age: { ...age, country: "FR" } }, saved), "PEOPLE_NOT_JOINED");
      await refused(vera.run({ kind: "join", ...details("vera") }), "PEOPLE_HANDLE_TAKEN");
      const again = await vera.run({ kind: "join", ...details("vera_2"), age: { ...age, country: "PT" } });
      expect(again).toMatchObject({ outcome: "joined", tenantId: vera.tenantId, profile: { audience: NEW_PROFILE_AUDIENCE } });
      expect(again.profile.memberId).not.toBe(vera.memberId);
      // Closing counted one on, and so did joining. A page that still shows the closed profile, at version 2, changes nothing.
      expect(again.profile.profileVersion).toBe(4);
      await refused(vera.run({ kind: "save_profile", expectedVersion: 2, displayName: "Old", audience: "everyone" }), "PEOPLE_PROFILE_STALE");
      await refused(page(vera, vera), "PEOPLE_NOT_FOUND");
      await close(await member("other"));
      const records = await vera.read({ view: "records" });
      expect(records).toMatchObject({ membership: { state: "joined", consent: "given" }, closedProfiles: [{ memberId: vera.memberId, handle: own("vera") }] });
      expect(records.ageConfirmations.map((row) => row.country)).toEqual(["ES", "ES", "FR", "PT"]);
      expect(records.consents.map((row) => [row.agreed, row.purpose, row.dataRegion])).toEqual(
        [true, false, true].map((agreed) => [agreed, MEMBER_CONSENT.purpose, MEMBER_DATA_REGION]),
      );
      await close(vera);
      expect((await vera.read({ view: "records" })).closedProfiles.map((row) => row.handle)).toEqual([own("vera"), own("vera_2")]);
    });

    it("deletes a marked account that never finished joining, and never one that can open a restaurant or was not marked", async () => {
      expect(await close(await someone({ marked: true }))).toMatchObject({ outcome: "account_deleted" });
      expect(await close(await member("both", "followers", { marked: true, restaurant: true }))).toMatchObject({ outcome: "membership_closed" });
      await refused(close(await someone()), "PEOPLE_NOT_JOINED");
    });

    it("is never refused for an old age answer or a withdrawn consent", async () => {
      const vera = await member("vera");
      await world().outdate(vera.accountId, "age");
      await withdraw(vera);
      expect(await close(vera)).toMatchObject({ outcome: "membership_closed" });
    });
  });

  it("never tells one person another's account, workspace or email", async () => {
    const [vera, ben] = [await member("vera", "everyone", { email: mail("vera") }), await member("ben")];
    const seen = JSON.stringify([await page(ben, vera), await page(visitor(), vera), await ben.read({ view: "find", handle: own("vera") })]);
    for (const secret of [vera.accountId, vera.tenantId, "example.test", PERSONAL_WORKSPACE_NAME]) expect(seen).not.toContain(secret);
  });
}

/** The rules that also need the safety migration: follows, blocks and hidden names. */
function followRules(createWorld: () => PeopleWorld | Promise<PeopleWorld>) {
  const { world, own, details, someone, member, save, visitor, page, found, withdraw, close, follow, answer, names } = stage(createWorld);
  const none = { iFollow: "no", followsMe: "no" };

  describe("following", () => {
    it("follows an open profile at once, and asks a followers-only one", async () => {
      const [vera, ben, cleo] = [await member("vera"), await member("ben", "members"), await member("cleo")];
      expect(await follow(vera, ben)).toMatchObject({ memberId: ben.memberId, relation: { iFollow: "yes", followsMe: "no" } });
      expect(await follow(ben, vera)).toMatchObject({ memberId: vera.memberId, relation: { iFollow: "requested", followsMe: "yes" } });
      await follow(ben, vera);
      await follow(cleo, vera);
      // Asking back answers nothing: each still waits for the other's yes.
      expect(await follow(vera, cleo)).toMatchObject({ relation: { iFollow: "requested", followsMe: "requested" } });
      expect(await page(ben, vera)).toMatchObject({ detail: "name_only", relation: { iFollow: "requested" } });
      expect([await names(vera, "requests"), await names(vera, "followers"), await names(ben, "following"), await names(ben, "requests")]).toEqual([["cleo", "ben"], [], [], []]);
      expect(await answer(vera, ben, true)).toMatchObject({ memberId: ben.memberId, relation: { iFollow: "yes", followsMe: "yes" } });
      expect(await answer(vera, cleo, false)).toMatchObject({ relation: { iFollow: "requested", followsMe: "no" } });
      for (const [person, yes] of [[ben, true], [ben, false], [cleo, true], [vera, false], [{ memberId: nobody }, true]] as const) {
        await refused(answer(vera, person, yes), "PEOPLE_REQUEST_GONE");
      }
      expect(await page(ben, vera)).toMatchObject({ detail: "full" });
      expect(await page(cleo, vera)).toMatchObject({ detail: "name_only", relation: { iFollow: "no" } });
      await refused(follow(vera, vera), "PEOPLE_SELF");
    });

    it("answers a repeated command as the first time and does it once", async () => {
      const [vera, ben, open] = [await member("vera"), await member("ben"), await member("open", "everyone")];
      await follow(ben, vera);
      const to = (kind: "follow" | "unfollow" | "remove_follower", { memberId }: Member) => ({ kind, memberId });
      const yes = { kind: "answer_follow" as const, memberId: ben.memberId, accept: true };
      await repeats([
        [vera, yes, { ...yes, accept: false }], [vera, to("follow", open), to("unfollow", open)],
        [vera, to("unfollow", open), to("unfollow", ben)], [vera, to("remove_follower", ben), to("remove_follower", open)],
      ]);
      expect([await names(vera, "following"), await names(vera, "followers")]).toEqual([[], []]);
    });

    it("shows everything to a follower but an only-me profile, and only on that person's page", async () => {
      const [vera, ben, cleo] = [await member("vera", "everyone"), await member("ben"), await member("cleo")];
      await follow(ben, vera);
      for (const audience of ["everyone", "members", "followers"] as const) {
        await save(vera, { audience });
        expect(await page(ben, vera), audience).toMatchObject({ detail: "full", relation: { iFollow: "yes", followsMe: "no" } });
      }
      expect(await page(cleo, vera)).toMatchObject({ detail: "name_only" });
      expect(await page(ben, cleo)).toMatchObject({ detail: "name_only", relation: none });
      await save(vera, { audience: "only_me" });
      await refused(page(ben, vera), "PEOPLE_NOT_FOUND");
      // The follow is still there, and a list names a person whatever their audience.
      expect([await names(vera, "followers"), await names(ben, "following")]).toEqual([["ben"], ["vera"]]);
    });

    it("keeps waiting requests and every follow through any change of audience", async () => {
      const [vera, ben, cleo, dora, eva] = [await member("vera"), await member("ben"), await member("cleo"), await member("dora"), await member("eva", "members")];
      await follow(vera, eva);
      await follow(ben, vera);
      await follow(dora, vera);
      await save(vera, { audience: "everyone" });
      expect(await names(vera, "requests")).toEqual(["dora", "ben"]);
      await follow(cleo, vera);
      // Someone who asked before the profile opened asks again and is let in.
      expect(await follow(dora, vera)).toMatchObject({ relation: { iFollow: "yes" } });
      for (const audience of ["followers", "only_me"] as const) {
        await save(vera, { audience });
        expect([await names(vera, "requests"), await names(vera, "followers"), await names(vera, "following")]).toEqual([["ben"], ["dora", "cleo"], ["eva"]]);
      }
      expect(await answer(vera, ben, true)).toMatchObject({ relation: { followsMe: "yes" } });
      // Following again changes nothing, the time included.
      await save(vera, { audience: "followers" });
      const before = await vera.read({ view: "followers" });
      expect(await follow(cleo, vera)).toMatchObject({ relation: { iFollow: "yes" } });
      expect(await vera.read({ view: "followers" })).toEqual(before);
    });

    it("needs a ready person to follow or say yes: the age answer first, then consent", async () => {
      const [vera, ben, open] = [await member("vera"), await member("ben"), await member("open", "members")];
      await follow(ben, vera);
      await world().outdate(vera.accountId, "age");
      await withdraw(vera);
      for (const work of [() => follow(vera, open), () => answer(vera, ben, true)]) await refused(work(), "PEOPLE_AGE_NEEDED");
      await vera.run({ kind: "confirm_age", age });
      for (const work of [() => follow(vera, open), () => answer(vera, ben, true)]) await refused(work(), "PEOPLE_CONSENT_NEEDED");
      expect(await page(vera, ben)).toMatchObject({ relation: { iFollow: "no", followsMe: "requested" } });
    });

    it("lets anyone take back a follow, say no and remove a follower, whatever their standing", async () => {
      const [vera, ben, cleo, dora] = [await member("vera"), await member("ben", "members"), await member("cleo"), await member("dora")];
      for (const one of [vera, dora]) await follow(one, ben);
      for (const one of [ben, cleo, dora]) await follow(one, vera);
      await answer(vera, ben, true);
      await world().outdate(vera.accountId, "age");
      await save(ben, { audience: "only_me" });
      for (const one of [vera, ben, cleo]) await withdraw(one);
      expect(await vera.run({ kind: "unfollow", memberId: ben.memberId })).toMatchObject({ relation: { iFollow: "no", followsMe: "yes" } });
      expect(await vera.run({ kind: "remove_follower", memberId: ben.memberId })).toMatchObject({ relation: none });
      expect(await answer(vera, cleo, false)).toMatchObject({ relation: none });
      expect(await dora.run({ kind: "unfollow", memberId: vera.memberId })).toMatchObject({ relation: none });
      expect([await names(vera, "requests"), await names(vera, "followers"), await names(vera, "following")]).toEqual([[], [], []]);
      expect(await names(dora, "following")).toEqual(["hidden"]);
      for (const kind of ["unfollow", "remove_follower"] as const) for (const memberId of [cleo.memberId, vera.memberId, nobody]) {
        expect(await vera.run({ kind, memberId })).toEqual({ version: 1, kind, replayed: false, memberId, relation: none });
      }
    });

    it("removes a follower and keeps the reader's own follow", async () => {
      const [vera, ben] = [await member("vera", "members"), await member("ben", "members")];
      await follow(vera, ben);
      await follow(ben, vera);
      expect(await vera.run({ kind: "remove_follower", memberId: ben.memberId })).toMatchObject({ relation: { iFollow: "yes", followsMe: "no" } });
    });

    it("refuses everyone who is signed out, and a follow or a list for someone who has not joined", async () => {
      const [vera, stranger] = [await member("vera", "everyone"), await someone()];
      const { memberId } = vera;
      for (const kind of ["follow", "unfollow", "remove_follower"] as const) await refused(visitor().run({ kind, memberId }), "SETUP_AUTH_REQUIRED");
      await refused(answer(visitor(), vera, false), "SETUP_AUTH_REQUIRED");
      await refused(follow(stranger, vera), "PEOPLE_NOT_JOINED");
      for (const view of ["followers", "following", "requests"] as const) {
        await refused(names(visitor(), view), "SETUP_AUTH_REQUIRED");
        await refused(names(stranger, view), "PEOPLE_NOT_JOINED");
      }
    });
  });

  describe("lists", () => {
    // One person follows at most 51 times here, because the safety migration limits follows and yeses by the hour.
    it("pages all three lists, newest first, and loses nobody when someone leaves a page", async () => {
      const [vera, open] = [await member("vera"), await member("open", "members")];
      const fans: Member[] = [];
      for (let n = 0; n <= PAGE_LIMIT; n += 1) {
        fans.push(await member(`fan${n}`, "members"));
        await follow(fans[n], vera);
        await follow(vera, fans[n]);
        await follow(fans[n], open);
      }
      const pages = async (by: Hands, view: FollowList["view"], between?: () => Promise<unknown>) => {
        const first = await by.read({ view });
        expect(first).toMatchObject({ view, accountId: by.accountId });
        expect(first.people).toHaveLength(PAGE_LIMIT);
        await between?.();
        const second = await by.read({ view, cursor: first.nextCursor ?? "" });
        expect(second.nextCursor).toBeNull();
        return [...first.people, ...second.people].map(({ person }) => person.state !== "former" && person.memberId);
      };
      const newest = fans.map((fan) => fan.memberId).reverse();
      const last = { memberId: fans[PAGE_LIMIT].memberId };
      expect(await pages(vera, "requests")).toEqual(newest);
      expect(await pages(vera, "following", () => vera.run({ kind: "unfollow", ...last }))).toEqual(newest);
      expect(await pages(open, "followers", () => open.run({ kind: "remove_follower", ...last }))).toEqual(newest);
    }, 120_000);

    it("dates a request from the question, and a follow from the yes, for both people", async () => {
      const [vera, ben, cleo] = [await member("vera"), await member("ben"), await member("cleo")];
      const dates = async (by: Hands, view: FollowList["view"]) => (await by.read({ view })).people.map(({ since }) => since);
      for (const one of [ben, cleo]) await follow(one, vera);
      const asked = await dates(vera, "requests");
      expect(await dates(vera, "requests")).toEqual(asked);
      for (const one of [cleo, ben]) await answer(vera, one, true);
      const [bens, cleos] = await dates(vera, "followers");
      expect([asked[1] < asked[0], asked[0] < cleos, cleos < bens]).toEqual([true, true, true]);
      expect([await dates(ben, "following"), await dates(cleo, "following")]).toEqual([[bens], [cleos]]);
      expect(await names(vera, "followers")).toEqual(["ben", "cleo"]);
    });

    it("hides a name in every list while consent is withdrawn or a moderator hides it", async () => {
      const [vera, ben, cleo, dora] = [await member("vera"), await member("ben", "members"), await member("cleo", "members"), await member("dora", "members")];
      for (const one of [ben, cleo]) await follow(vera, one);
      for (const one of [ben, cleo, dora]) await follow(one, vera);
      for (const one of [ben, cleo]) await answer(vera, one, true);
      await withdraw(ben);
      await world().hideName(cleo.accountId);
      expect(await vera.read({ view: "following" })).toMatchObject({ people: [cleo, ben].map(({ memberId }) => ({ person: { state: "hidden", memberId } })) });
      expect(await names(vera, "followers")).toEqual(["hidden", "hidden"]);
      const agree = (by: Hands) => by.run({ kind: "set_consent", consent });
      await withdraw(dora);
      expect(await names(vera, "requests")).toEqual(["hidden"]);
      await agree(dora);
      expect(await names(vera, "requests")).toEqual(["dora"]);
      await world().hideName(dora.accountId);
      expect(await names(vera, "requests")).toEqual(["hidden"]);
      // Agreeing again brings the name back, with every follow, but not a name that a moderator hid.
      await withdraw(cleo);
      for (const one of [ben, cleo]) await agree(one);
      expect(await names(vera, "following")).toEqual(["hidden", "ben"]);
      expect(await page(vera, ben)).toMatchObject({ detail: "full", relation: { iFollow: "yes", followsMe: "yes" } });
      // Old answers hide nobody.
      await world().outdate(ben.accountId, "age");
      await world().outdate(ben.accountId, "consent");
      expect(await names(vera, "following")).toEqual(["hidden", "ben"]);
    });
  });

  describe("blocks and hidden names", () => {
    it("answers a follow, a page and a search the same for everyone who can't be found", async () => {
      const ben = await member("ben");
      const secret = await member("secret", "only_me");
      const [blocked, blocks] = [await member("blocked", "everyone"), await member("blocks", "everyone")];
      const [nameless, withdrawn, closed] = [await member("nameless", "everyone"), await member("withdrawn", "everyone"), await member("closed", "everyone")];
      await world().block(ben.accountId, blocked.accountId);
      await world().block(blocks.accountId, ben.accountId);
      await world().hideName(nameless.accountId);
      await withdraw(withdrawn);
      await close(closed);
      for (const person of [secret, blocked, blocks, nameless, withdrawn, closed, { ...ben, memberId: nobody, handle: "nobody" }]) {
        await refused(page(ben, person), "PEOPLE_NOT_FOUND");
        await refused(follow(ben, person), "PEOPLE_NOT_FOUND");
        expect(await found(ben, person.handle), person.handle).toEqual([]);
      }
      await refused(page(visitor(), nameless), "PEOPLE_NOT_FOUND");
      // Someone whose name a moderator hid still sees it, and a new one stays hidden from the others.
      await save(nameless, { displayName: "New" });
      expect(await page(nameless, nameless)).toMatchObject({ person: { state: "member", displayName: "New" } });
      await refused(page(ben, nameless), "PEOPLE_NOT_FOUND");
      expect(await found(nameless, "nameless")).toEqual([]);
    });

    it("ends follows and requests both ways with a block, and an unblock brings none back", async () => {
      const [vera, ben, cleo] = [await member("vera", "members"), await member("ben"), await member("cleo")];
      for (const one of [ben, cleo]) await follow(one, vera);
      await follow(vera, ben);
      await world().block(vera.accountId, ben.accountId);
      expect([await names(vera, "followers"), await names(ben, "requests")]).toEqual([["cleo"], []]);
      await world().block(ben.accountId, vera.accountId);
      // One block is enough to keep both apart.
      await world().unblock(vera.accountId, ben.accountId);
      for (const [reader, person] of [[ben, vera], [vera, ben]] as const) await refused(page(reader, person), "PEOPLE_NOT_FOUND");
      await world().unblock(ben.accountId, vera.accountId);
      expect(await page(ben, vera)).toMatchObject({ detail: "full", relation: none });
    });

    it("ends every follow of someone who leaves, and no other", async () => {
      const [vera, ben, cleo, dora] = [await member("vera", "everyone"), await member("ben", "everyone"), await member("cleo"), await member("dora")];
      await follow(vera, ben);
      for (const one of [ben, cleo]) await follow(one, vera);
      await follow(cleo, ben);
      await follow(vera, cleo);
      await save(vera, { audience: "followers" });
      await follow(dora, vera);
      const { memberId } = vera;
      await close(vera);
      // The question that Dora asked is gone too. Only an answer that goes by the follow row alone can show it.
      expect(await dora.run({ kind: "remove_follower", memberId })).toMatchObject({ relation: none });
      expect(await names(cleo, "requests")).toEqual([]);
      expect([await names(ben, "followers"), await names(ben, "following"), await names(cleo, "following")]).toEqual([["cleo"], [], ["ben"]]);
      await vera.run({ kind: "join", ...details("vera_2") });
      expect([await names(vera, "followers"), await names(vera, "following")]).toEqual([[], []]);
    });

    it("keeps a block when either of the two leaves and joins again", async () => {
      const [vera, ben] = [await member("vera", "everyone"), await member("ben")];
      await world().block(ben.accountId, vera.accountId);
      await close(vera);
      const { profile } = await vera.run({ kind: "join", ...details("vera_2") });
      await save(vera, { audience: "everyone" });
      expect(profile.handle).toBe(own("vera_2"));
      await refused(page(ben, profile), "PEOPLE_NOT_FOUND");
      expect(await found(ben, "vera_2")).toEqual([]);
      await close(ben);
      await ben.run({ kind: "join", ...details("ben_2") });
      await refused(page(ben, profile), "PEOPLE_NOT_FOUND");
    });
  });
}

describe("people in memory", () => {
  membershipRules(createPeopleWorld);
  followRules(createPeopleWorld);

  describe("what the port leaves to others", () => {
    const { world, own, someone, member, details, page, follow, names } = stage(createPeopleWorld);

    it("answers the two refusals that the route owns, so that a screen can show them", async () => {
      const [vera, ben] = [await member("vera"), await member("ben")];
      const command = { version: 1 as const, accountId: ben.accountId, operationKey: crypto.randomUUID(), kind: "confirm_age" as const, age };
      expect(await world().reader(vera.accountId).run(command)).toEqual({ ok: false, code: "ACCOUNT_CHANGED" });
      await refused(vera.run({ kind: "delete_account", currentPassword: "not this one" }), "PEOPLE_PASSWORD_WRONG");
      expect(await vera.read({ view: "me" })).toMatchObject({ state: "joined" });
    });

    it("tells an account that has not joined to join, and leaves the visitor's page to the route", async () => {
      await refused(page(await someone(), await member("vera", "everyone")), "PEOPLE_NOT_JOINED");
    });

    it("refuses a place in a list that it did not hand out, and keeps a request at the time it was first asked", async () => {
      const [vera, ben, cleo] = [await member("vera"), await member("ben"), await member("cleo")];
      for (const cursor of ["made-up", "x y", `2026-01-01 ${nobody}`]) await refused(vera.read({ view: "followers", cursor }), "PEOPLE_REQUEST_INVALID");
      for (const one of [ben, cleo, ben]) await follow(one, vera);
      expect(await names(vera, "requests")).toEqual(["cleo", "ben"]);
    });

    it("never hands out what it stores", async () => {
      const vera = await someone();
      const key = crypto.randomUUID();
      (await vera.run({ kind: "join", ...details("vera") }, key)).profile.displayName = "Changed outside";
      expect(await vera.run({ kind: "join", ...details("vera") }, key)).toMatchObject({ replayed: true, profile: { handle: own("vera"), displayName: "Name of vera" } });
    });
  });
});
