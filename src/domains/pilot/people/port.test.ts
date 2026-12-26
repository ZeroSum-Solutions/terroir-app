import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  AGE_RULE, AUDIENCES, DISPLAY_NAME_MAX, HANDLE_MAX, MEMBER_CONSENT, NEW_PROFILE_AUDIENCE, PEOPLE_REFUSALS, RESERVED_HANDLES,
  accountCreatedSchema, createAccountSchema, displayNameSchema, findTextSchema, followListSchema, followStateSchema, foundPeopleSchema, handleSchema,
  isPeopleRefusal, isReservedHandle, memberAnswerSchema, memberCommandSchema, memberRecordsSchema, myMembershipSchema,
  peopleCommandSchema, peopleQuerySchema, personPageSchema, personSchema,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const signedIn = { version: 1, accountId: id(1), operationKey: id(2) };
const details = {
  handle: "vera_01", displayName: "Vera",
  age: { oldEnough: true, ruleVersion: AGE_RULE.version, country: "ES" },
  consent: { agreed: true, version: MEMBER_CONSENT.version },
};
const create = { version: 1, kind: "create_account", email: "vera@example.test", password: "long enough", ...details };
const member = { state: "member", memberId: id(5), handle: "vera_01", displayName: "Vera" };
const COMMANDS: Record<string, unknown>[] = [
  { ...signedIn, kind: "join", ...details },
  { ...signedIn, kind: "confirm_age", age: details.age },
  { ...signedIn, kind: "save_profile", expectedVersion: 1, displayName: "Vera", audience: "members" },
  { ...signedIn, kind: "set_consent", consent: { agreed: false, version: MEMBER_CONSENT.version } },
  { ...signedIn, kind: "delete_account", currentPassword: "long enough" },
  { ...signedIn, kind: "follow", memberId: id(5) },
  { ...signedIn, kind: "unfollow", memberId: id(5) },
  { ...signedIn, kind: "answer_follow", memberId: id(5), accept: true },
  { ...signedIn, kind: "remove_follower", memberId: id(5) },
];
const kinds = (schema: { options: readonly { shape: { kind: { value: string } } }[] }) => schema.options.map((option) => option.shape.kind.value).sort();

/** Every property name a schema can carry, however deep. */
function fieldsOf(schema: z.ZodType): Set<string> {
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    const { properties } = node as { properties?: Record<string, unknown> };
    for (const name of Object.keys(properties ?? {})) names.add(name);
    Object.values(node).forEach(walk);
  };
  walk(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }));
  return names;
}

describe("people commands", () => {
  it("has a valid example of every signed-in command, and an answer for each", () => {
    expect(COMMANDS.map((command) => command.kind).sort()).toEqual(kinds(memberCommandSchema));
    expect(kinds(memberAnswerSchema)).toEqual(kinds(memberCommandSchema));
    for (const command of COMMANDS) expect(peopleCommandSchema.safeParse(command).success, String(command.kind)).toBe(true);
    expect(peopleCommandSchema.safeParse(create).success).toBe(true);
  });

  it.each(COMMANDS)("refuses $kind with any field missing, or with a field it does not know", (command) => {
    for (const missing of Object.keys(command)) {
      expect(memberCommandSchema.safeParse({ ...command, [missing]: undefined }).success, missing).toBe(false);
    }
    for (const extra of ["actorId", "tenantId", "marked", "email", "birthDate"]) {
      expect(memberCommandSchema.safeParse({ ...command, [extra]: id(9) }).success, extra).toBe(false);
    }
  });

  it("refuses to join without an age answer or an answer to the terms", () => {
    for (const base of [create, COMMANDS[0]]) {
      for (const missing of Object.keys(base)) expect(peopleCommandSchema.safeParse({ ...base, [missing]: undefined }).success, missing).toBe(false);
      for (const part of ["age", "consent"] as const) for (const missing of Object.keys(details[part])) {
        expect(peopleCommandSchema.safeParse({ ...base, [part]: { ...details[part], [missing]: undefined } }).success, missing).toBe(false);
      }
      expect(peopleCommandSchema.safeParse({ ...base, age: { ...details.age, birthDate: "1990-01-01" } }).success).toBe(false);
    }
  });

  it("does not let a joining person choose an audience, because a new profile is followers only", () => {
    expect(NEW_PROFILE_AUDIENCE).toBe("followers");
    for (const base of [create, COMMANDS[0]]) expect(peopleCommandSchema.safeParse({ ...base, audience: "everyone" }).success).toBe(false);
    expect([...fieldsOf(createAccountSchema)].sort()).toEqual([
      "age", "agreed", "consent", "country", "displayName", "email", "handle", "kind", "oldEnough", "password", "ruleVersion", "version",
    ]);
  });

  it("tidies the email and measures the password in bytes, without trimming it", () => {
    expect(createAccountSchema.parse({ ...create, email: "  Vera@Example.TEST " }).email).toBe("vera@example.test");
    expect(createAccountSchema.parse({ ...create, password: "  spaces  " }).password).toBe("  spaces  ");
    expect(createAccountSchema.safeParse({ ...create, password: "short" }).success).toBe(false);
    expect(createAccountSchema.safeParse({ ...create, password: "é".repeat(36) }).success).toBe(true);
    expect(createAccountSchema.safeParse({ ...create, password: "é".repeat(37) }).success).toBe(false);
  });

  it("answers a new account and a used email with the same words, and names nobody", () => {
    expect([...fieldsOf(accountCreatedSchema)].sort()).toEqual(["kind", "next", "version"]);
    expect(accountCreatedSchema.shape.next.value).toBe("sign_in");
    expect(Object.keys(PEOPLE_REFUSALS).filter((code) => /EMAIL/.test(code))).toEqual([]);
  });
});

describe("handles and names", () => {
  it.each(["abc", "vera_01", "a1b", "a".repeat(HANDLE_MAX), "a_b_c"])("takes the handle %s", (handle) => {
    expect(handleSchema.parse(` ${handle.toUpperCase()} `)).toBe(handle);
  });
  it.each(["ab", "1abc", "_abc", "abc_", "a__b", "a-b", "a b", "véra", "@vera", "a".repeat(HANDLE_MAX + 1)])("refuses the handle %s", (handle) => {
    expect(handleSchema.safeParse(handle).success).toBe(false);
  });

  it("reserves only handles that could be typed, once each", () => {
    expect(new Set(RESERVED_HANDLES).size).toBe(RESERVED_HANDLES.length);
    for (const handle of RESERVED_HANDLES) expect(handleSchema.parse(handle)).toBe(handle);
    expect([isReservedHandle("admin"), isReservedHandle("terroir_help"), isReservedHandle("vera_01")]).toEqual([true, true, false]);
  });

  it.each(["Vera", "Vera Ñandú", "李 娜", "नेहा", "V", "é".repeat(DISPLAY_NAME_MAX), "Vera 🍷", "Domaine du Terroir", "शर्मा क्\u200dष", "Vera 👩\u200d🌾"])("takes the name %s", (name) => {
    expect(displayNameSchema.parse(` ${name} `)).toBe(name);
  });
  it.each<[string, string]>([
    ["nothing", "  "], ["a line break", "Vera\nAdmin"], ["text turned round", "Vera\u202eadmin"], ["a hidden space", "Ve\u200bra"], ["a hidden note mark", "Ve\ufff9ra"],
    ["a blank letter", "\u3164"], ["half a character", "Vera\ud83c"], ["no letter or digit", "🍷"], ["too much", "é".repeat(DISPLAY_NAME_MAX + 1)],
    ["our label for a closed profile", "Former\u00a0 member"], ["our label for a hidden name", "NAME hid\u200dden"],
    ["a joiner and a space before our name", "\u200c Terroir Support"], ["a space and a joiner after our label", "Former member \u200d"],
    ["an unseen mark in our label", "Former\u034f member"], ["an unseen mark in our name", "T\u034ferroir Support"],
    ["an unseen emoji mark after our label", "Name hidden\ufe0f"], ["our own name in front", "Terroir Support"], ["a handle that may be another person's", "Vera @vera_02"],
  ])("refuses a name with %s", (_why, name) => {
    expect(displayNameSchema.safeParse(name).success).toBe(false);
  });

  it("finds by a typed handle with or without the @, and never by one letter or a wildcard", () => {
    expect([findTextSchema.parse("@Vera_"), findTextSchema.parse(" vera ")]).toEqual(["vera_", "vera"]);
    for (const text of ["", "@", "ve", "ver%", "ver*", "@@vera"]) expect(findTextSchema.safeParse(text).success, text).toBe(false);
  });
});

describe("what other people can read", () => {
  it("names a member, a hidden name and a former member, and gives a former member no id", () => {
    expect(personSchema.safeParse(member).success).toBe(true);
    expect(personSchema.safeParse({ state: "hidden", memberId: id(5) }).success).toBe(true);
    expect(personSchema.safeParse({ state: "former" }).success).toBe(true);
    expect(personSchema.safeParse({ state: "former", memberId: id(5) }).success).toBe(false);
    expect(personSchema.safeParse({ state: "hidden", memberId: id(5), displayName: "Vera" }).success).toBe(false);
  });

  it("shows of another person only these fields", () => {
    const person = ["displayName", "handle", "memberId", "state"];
    const fields = (schema: z.ZodType) => [...fieldsOf(schema)].sort();
    expect(fields(personSchema)).toEqual(person);
    expect(fields(personPageSchema)).toEqual([...person, "detail", "followsMe", "iFollow", "isMe", "person", "relation", "version", "view"].sort());
    expect(fields(foundPeopleSchema)).toEqual([...person, "people", "version", "view"].sort());
    expect(fields(followListSchema)).toEqual([...person, "accountId", "nextCursor", "people", "person", "since", "version", "view"].sort());
    const aboutThem = memberAnswerSchema.options.filter(({ shape }) => "memberId" in shape);
    expect(aboutThem.length).toBe(4);
    for (const answer of aboutThem) expect(fields(answer)).toEqual(["followsMe", "iFollow", "kind", "memberId", "relation", "replayed", "version"]);
    expect(followStateSchema.options).toEqual(["no", "requested", "yes"]);
    expect(personSchema.safeParse({ ...member, bio: "Hello" }).success).toBe(false);
  });

  it("checks a stored name and never tidies it, so a bad row shows", () => {
    expect(personSchema.safeParse({ ...member, handle: " VERA_01 " }).success).toBe(false);
    expect(personSchema.parse({ ...member, displayName: "\u00a0Vera" })).toEqual({ ...member, displayName: "\u00a0Vera" });
  });

  it("finds only members with a name to show", () => {
    const found = (person: unknown) => foundPeopleSchema.safeParse({ version: 1, view: "find", people: [person] }).success;
    expect([found(member), found({ state: "hidden", memberId: id(5) }), found({ state: "former" })]).toEqual([true, false, false]);
  });

  it("asks for a birth date nowhere, and gives no password or email back", () => {
    // The walk reaches the deepest fields, so an empty list below means something.
    expect([...fieldsOf(peopleCommandSchema)]).toEqual(expect.arrayContaining(["email", "currentPassword", "oldEnough", "accept"]));
    for (const schema of [peopleCommandSchema, memberAnswerSchema, myMembershipSchema, memberRecordsSchema]) {
      expect([...fieldsOf(schema)].filter((name) => /birth|dob/i.test(name))).toEqual([]);
    }
    for (const schema of [memberAnswerSchema, accountCreatedSchema, myMembershipSchema, memberRecordsSchema]) {
      expect([...fieldsOf(schema)].filter((name) => /mail|password/i.test(name))).toEqual([]);
    }
  });

  const page = { version: 1, view: "person", detail: "name_only", person: member, isMe: false, relation: { iFollow: "requested", followsMe: "no" } };
  it.each<[string, Record<string, unknown>, boolean]>([
    ["a name with a pending request", {}, true],
    ["a visitor's view of an open profile", { detail: "full", relation: null }, true],
    ["my own page", { detail: "full", isMe: true, relation: null }, true],
    ["my own page cut to a name", { isMe: true, relation: null }, false],
    ["my own page with a follow of myself", { detail: "full", isMe: true }, false],
    ["the page of a former member", { person: { state: "former" } }, false],
    ["a page for someone else's hidden name", { person: { state: "hidden", memberId: id(5) } }, false],
    ["my own page without my name", { person: { state: "hidden", memberId: id(5) }, detail: "full", isMe: true, relation: null }, false],
    ["a visitor given only a name", { relation: null }, false],
    ["only a name for a follower who was accepted", { relation: { iFollow: "yes", followsMe: "no" } }, false],
  ])("reads a person page: %s", (_what, change, good) => {
    expect(personPageSchema.safeParse({ ...page, ...change }).success).toBe(good);
  });

  it("keeps the four audience words in this order", () => {
    expect(AUDIENCES).toEqual(["everyone", "members", "followers", "only_me"]);
  });
});

describe("reads and refusals", () => {
  it("tells marked and joined apart, and never calls a profile joined without its workspace", () => {
    const notJoined = { version: 1, view: "me", state: "not_joined", accountId: id(1), marked: false };
    expect(myMembershipSchema.safeParse(notJoined).success).toBe(true);
    expect(myMembershipSchema.safeParse({ ...notJoined, state: "joined", ageConfirmed: true, consent: "given" }).success).toBe(false);
  });

  it("reads another person's page by id only, and lists only for the reader", () => {
    expect(peopleQuerySchema.safeParse({ view: "person", id: id(5) }).success).toBe(true);
    expect(peopleQuerySchema.safeParse({ view: "person", id: "vera_01" }).success).toBe(false);
    expect(peopleQuerySchema.safeParse({ view: "followers", id: id(5) }).success).toBe(false);
  });

  it("says each refusal in plain sentences, with a status and no inside words", () => {
    for (const [code, { status, message }] of Object.entries(PEOPLE_REFUSALS)) {
      expect(message, code).toMatch(/^[A-Z][^_]+\.$/);
      expect(message, code).not.toMatch(/scope|tenant|actor|grant|marked|[A-Z]{3}/);
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(500);
    }
    expect([isPeopleRefusal("PEOPLE_NOT_FOUND"), isPeopleRefusal("toString"), isPeopleRefusal("SETUP_DENIED")]).toEqual([true, false, false]);
  });
});
