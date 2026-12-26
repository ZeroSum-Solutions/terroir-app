import { beforeEach, describe, expect, it } from "vitest";

import { createPeopleWorld, type PeopleWorld } from "./fake";
import {
  AGE_RULE, FIND_LIMIT, MEMBER_CONSENT, MEMBER_DATA_REGION, NEW_PROFILE_AUDIENCE, PERSONAL_WORKSPACE_NAME,
  accountCreatedSchema, followListSchema, foundPeopleSchema, memberAnswerSchema, memberRecordsSchema, myMembershipSchema, personPageSchema,
  type Audience, type MemberAnswer, type MemberCommand, type PeopleQuery, type PeopleRefusalCode,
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

describe("people in memory", () => {
  membershipRules(createPeopleWorld);

  describe("what the port leaves to others", () => {
    const { world, own, someone, member, details, page } = stage(createPeopleWorld);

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

    it("never hands out what it stores", async () => {
      const vera = await someone();
      const key = crypto.randomUUID();
      (await vera.run({ kind: "join", ...details("vera") }, key)).profile.displayName = "Changed outside";
      expect(await vera.run({ kind: "join", ...details("vera") }, key)).toMatchObject({ replayed: true, profile: { handle: own("vera"), displayName: "Name of vera" } });
    });
  });
});
