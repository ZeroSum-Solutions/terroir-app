import { describe, expect, it } from "vitest";
import { z } from "zod";

import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import {
  isProducerRefusal, matchesProducerResult, pageNameSchema, PRODUCER_HOURLY_ALLOWANCES, PRODUCER_NAME_MAX, PRODUCER_REFUSALS, PRODUCER_REGION_MAX, PRODUCER_VIEWS,
  PRODUCER_WORDS_MAX, producerCommandSchema, producerNameKey, producerNameSchema, producerQuerySchema, producerRequestSchema, producerResultSchema,
  producerSearchWords, producerViewAnswerSchema, type ProducerCommand, type ProducerView,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-26T12:00:00.000000Z";
const page = { pageId: id(1) };
const COMMANDS: ProducerCommand[] = [
  { kind: "add_page", name: "Bodega Ñu", country: "ES" }, { kind: "claim", ...page, statement: "I make the wine." }, { kind: "withdraw_claim", ...page, claimId: id(3) },
  { kind: "save_page", ...page, placeId: id(7), expectedVersion: 1, name: "Bodega Ñu", region: null, about: "One.\nTwo." }, { kind: "invite", ...page, memberId: id(2), role: "writer" },
  { kind: "withdraw_invite", ...page, memberId: id(2), inviteId: id(8) }, { kind: "answer_invite", ...page, inviteId: id(8), accept: true }, { kind: "set_role", ...page, memberId: id(2), placeId: id(7), role: "manager" },
  { kind: "remove_member", ...page, memberId: id(2), placeId: id(7) }, { kind: "leave", ...page, placeId: id(7), endTeam: false },
  { kind: "decide_claim", claimId: id(3), accept: true, note: "Fits.", claimsSeen: 1 }, { kind: "end_team", claimId: id(3), falseClaim: true, note: "Not theirs." },
];
const accepts = (command: unknown) => producerCommandSchema.safeParse(command).success;
const named = (name: string) => producerNameSchema.safeParse(name).success;

/** Every property name a schema can carry, however deep. */
function fieldsOf(schema: z.ZodType): Set<string> {
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    for (const name of Object.keys((node as { properties?: object }).properties ?? {})) names.add(name);
    Object.values(node).forEach(walk);
  };
  walk(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }));
  return names;
}

describe("a producer's name", () => {
  it.each([
    ["Château d’Yquem", "chateau dyquem"], ["CHATEAU D'YQUEM", "chateau dyquem"], ["  Cha\u0302teau   d‘Yquem ", "chateau dyquem"], ["Cht. L'Œuf & Fils", "cht loeuf fils"],
    ["Weingut Groß", "weingut gross"], ["Ærø Łódź", "aero lodz"], ["İzmir", "izmir"], ["Κτήμα Βιβλίας", "κτημα βιβλιασ"], ["シャトー・メルシャン", "シャトー メルシャン"], ["بيت العنب", "بيت العنب"], ["ⅣⅤ 2nd", "ivv 2nd"],
    ["Vin\u200bo", "vino"], ["…", ""], ["Kavaklıdere", "kavaklidere"], ["KAVAKLIDERE", "kavaklidere"], ["Đurđević", "durdevic"], ["Domaine de l\u02bcÉtang", "domaine de letang"],
    // Letters that nobody sees, and signs that look like an apostrophe. A key that kept one would let a second page look like the first.
    ["Estate\ufe0f", "estate"], ["Es\u3164tate", "estate"], ["Es\u00adtate", "estate"], ["Ch\u02bbteau d\u02b9Yquem", "chteau dyquem"], ["d\u02bfYquem", "dyquem"],
    // Rows that the database's own key must match too: it has to list the marks itself, and to know the outlined letters of Unicode 16.
    ["グレイス", "ク\u3099レイス"], ["バロン", "ハ\u3099ロン"], ["パロン", "ハ\u309aロン"], ["काठी", "काठी"], ["कोठी", "कोठी"], ["ไร่องุ่น", "ไร่องุ่น"], ["יַיִן", "יַיִן"],
    ["\u{1CCD6}\u{1CCD7} \u{1CCF1}", "ab 1"],
  ])("%s has the key %j", (name, key) => { expect(producerNameKey(name)).toBe(key); });

  it("has the same key in capitals, and a key is its own key", () => {
    for (const name of ["Château d’Yquem", "Κτήμα Βιβλίας", "Domaine Ægir", "Weingut Groß", "Bodega Ñu"]) {
      expect(producerNameKey(name.toUpperCase())).toBe(producerNameKey(name));
      expect(producerNameKey(producerNameKey(name))).toBe(producerNameKey(name));
    }
  });

  it("keeps the marks that make another letter in other alphabets, and no joiner", () => {
    expect(producerNameKey("ブドウ")).not.toBe(producerNameKey("フトウ"));
    expect(producerNameKey("सुला वाइन")).toBe("सुला वाइन");
    expect(named("می\u200cخانه")).toBe(true);
    expect(producerNameKey("می\u200cخانه")).toBe(producerNameKey("میخانه"));
  });

  it("is found by what stands behind an apostrophe too", () => {
    expect(producerSearchWords("Château d’Yquem")).toEqual(["chateau", "dyquem", "d", "yquem"]);
    expect(producerSearchWords("Domaine de l\u02bcÉtang")).toEqual(["domaine", "de", "letang", "l", "etang"]);
    expect(producerSearchWords("Bodega Ñu")).toEqual(["bodega", "nu"]);
  });

  it("takes the letters of every alphabet and the signs that names use, trimmed", () => {
    for (const name of ["Château d’Yquem", "Dr. H. Thanisch (Erben)", "Weingut Müller-Thurgau & Söhne", "Κτήμα", "シャトー・メルシャン", "काठी", "1+1=".slice(0, 3), "Terroir al Límit", "Bodega\u00a0Ñu".replace("\u00a0", " ")]) {
      expect(named(name), name).toBe(true);
    }
    expect(producerNameSchema.parse("  Bodega Ñu ")).toBe("Bodega Ñu");
  });

  it("refuses what could pass for something else, for us, or for nothing", () => {
    const names = [
      "", "  ", "...", "Estate 🍷", "Estate ✓", "Estate\u202e", "Es\u200btate", "Est\u0000ate", "Est\nate", "Est\ud800ate", "<b>Estate</b>", "Este\u0301\u0301\u0301\u0301\u0301te",
      "Terroir", "TERROIR", "Terroir Support", "Terroir. Admin", "Terroir’", "Terroir\u02bc", "Terroır Support", "x".repeat(PRODUCER_NAME_MAX + 1),
    ];
    for (const name of names) expect(named(name), JSON.stringify(name)).toBe(false);
  });
});

describe("commands", () => {
  it("have a valid example of every kind", () => {
    expect(COMMANDS.map(({ kind }) => kind)).toEqual(producerCommandSchema.options.map((option) => option.shape.kind.value));
    for (const command of COMMANDS) expect(accepts(command), command.kind).toBe(true);
  });

  it.each(COMMANDS)("$kind is refused with a field missing, and with one that names who is acting", (command) => {
    for (const missing of Object.keys(command)) expect(accepts({ ...command, [missing]: undefined }), missing).toBe(false);
    for (const extra of ["actorId", "accountId", "teamId", "hidden", "by"]) expect(accepts({ ...command, [extra]: id(9) }), extra).toBe(false);
    expect(producerRequestSchema.safeParse({ version: 1, accountId: id(4), operationKey: id(5), command, actorId: id(9) }).success).toBe(false);
  });

  it("take words with line breaks and no other control character, and ids as the database writes them", () => {
    const claim = (statement: string) => accepts({ kind: "claim", ...page, statement });
    expect(claim("One.\nTwo.")).toBe(true);
    for (const text of [" ", "a\u0000b", "a\u001bb", "a\tb", "a\u0085b", "a\ud800b", "x".repeat(PRODUCER_WORDS_MAX + 1)]) expect(claim(text), JSON.stringify(text)).toBe(false);
    expect(accepts({ ...COMMANDS[2], pageId: "ABCDEF00-0000-4000-8000-000000000000" })).toBe(false);
    for (const country of ["es", "ESP", ""]) expect(accepts({ kind: "add_page", name: "Bodega", country })).toBe(false);
    for (const claimsSeen of [0, 1.5, -1]) expect(accepts({ ...COMMANDS[10], claimsSeen })).toBe(false);
  });

  it("carry what the screen showed, so that an old tab can't act on a newer claim, invitation or place", () => {
    const bound = { withdraw_claim: "claimId", withdraw_invite: "inviteId", answer_invite: "inviteId", save_page: "placeId", set_role: "placeId", remove_member: "placeId", leave: "placeId" };
    for (const command of COMMANDS.filter(({ kind }) => kind in bound)) {
      const field = bound[command.kind as keyof typeof bound];
      expect(accepts(command)).toBe(true);
      for (const value of [undefined, null, "", "mine"]) expect(accepts({ ...command, [field]: value }), `${command.kind} ${value}`).toBe(false);
    }
  });

  it("check every field of words, and every role", () => {
    for (const text of ["", " ", "a\u0000b", "a\ud800b"]) {
      for (const field of ["region", "about"]) expect(accepts({ ...COMMANDS[3], [field]: text }), `${field} ${JSON.stringify(text)}`).toBe(false);
      for (const command of COMMANDS.slice(10)) expect(accepts({ ...command, note: text }), `note ${JSON.stringify(text)}`).toBe(false);
    }
    expect([PRODUCER_REGION_MAX, PRODUCER_REGION_MAX + 1].map((length) => accepts({ ...COMMANDS[3], region: "x".repeat(length) }))).toEqual([true, false]);
    for (const command of COMMANDS) if ("role" in command) expect(accepts({ ...command, role: "owner" })).toBe(false);
  });

  it("leave photos alone when they are not named, and take each photo once", () => {
    const save = (photos: unknown) => accepts({ ...COMMANDS[3], photos });
    const photo = { mediaId: id(7), description: null };
    expect([save({ photos: [photo], shown: [] }), save({ photos: [photo, photo], shown: [] }), save([photo]), save(null)]).toEqual([true, false, false, false]);
  });
});

describe("results", () => {
  const request = (command: ProducerCommand) => ({ version: 1 as const, accountId: id(4), operationKey: id(5), command });
  const result = (command: ProducerCommand, more = {}) => ({
    version: 1, operationKey: id(5), replayed: false, kind: command.kind, pageId: id(1), pageVersion: command.kind === "save_page" ? 2 : null, outcome: "done",
    claimId: ["claim", "withdraw_claim", "decide_claim", "end_team"].includes(command.kind) ? id(3) : null, ...more,
  });

  it.each(COMMANDS)("of $kind prove that request and no other", (command) => {
    const answer = producerResultSchema.parse(result(command));
    expect(matchesProducerResult(request(command), answer)).toBe(true);
    expect(matchesProducerResult({ ...request(command), operationKey: id(6) }, answer)).toBe(false);
    for (const other of COMMANDS) if (other.kind !== command.kind) expect(matchesProducerResult(request(other), answer), other.kind).toBe(false);
    if ("pageId" in command) expect(matchesProducerResult(request(command), { ...answer, pageId: id(8) })).toBe(false);
    if ("claimId" in command) expect(matchesProducerResult(request(command), { ...answer, claimId: id(8) })).toBe(false);
  });

  it.each(COMMANDS)("of $kind carry a claim and a version when they should, and only then", (command) => {
    const { claimId, pageVersion } = result(command);
    expect(producerResultSchema.safeParse(result(command, { claimId: claimId === null ? id(3) : null })).success).toBe(false);
    expect(producerResultSchema.safeParse(result(command, { pageVersion: pageVersion === null ? 2 : null })).success).toBe(false);
  });
});

describe("what a reader is told", () => {
  const PEOPLE = ["memberId", "handle", "displayName", "person", "by", "members", "accountId", "actorId", "statement", "note", "teamId", "claimId"];

  it("names nobody of a team in the views that are for everyone", () => {
    for (const view of ["directory", "page", "wines", "of_wine"] as const) {
      const fields = fieldsOf(PRODUCER_VIEWS[view]);
      // `me` is the reader's own part of a page, and a visitor has none: the claim it names is the reader's own.
      expect(PEOPLE.filter((field) => fields.has(field)), view).toEqual(view === "page" ? ["claimId"] : []);
    }
    // The rule that a page was hidden under is in the answer to its team alone: nobody else opens a hidden page.
    expect(fieldsOf(PRODUCER_VIEWS.directory).has("hiddenFor")).toBe(false);
    expect([...fieldsOf(pageNameSchema)].sort()).toEqual(["name", "pageId", "state"]);
  });

  it("shows a moderator's reason to moderators only, and a claimant's words to them and the claimant", () => {
    const having = (field: string) => (Object.keys(PRODUCER_VIEWS) as ProducerView[]).filter((view) => fieldsOf(PRODUCER_VIEWS[view]).has(field));
    expect(having("note")).toEqual(["claims"]);
    expect(having("statement")).toEqual(["my_claims", "claims"]);
    // An account id is only ever the reader's own, on the envelope.
    expect(having("accountId")).toEqual([]);
  });

  it("answers in the envelope of the view that was asked for", () => {
    const answer = { version: 1, accountId: null, view: "of_wine", body: { pages: [] } };
    expect(producerViewAnswerSchema("of_wine").safeParse(answer).success).toBe(true);
    expect(producerViewAnswerSchema("directory").safeParse(answer).success).toBe(false);
    expect(producerViewAnswerSchema("of_wine").safeParse({ ...answer, signedInAs: id(4) }).success).toBe(false);
  });

  it("tells a page from a person, and a hidden page without its name", () => {
    expect(pageNameSchema.safeParse({ state: "hidden_page", pageId: id(1), name: "Bodega" }).success).toBe(false);
    expect(pageNameSchema.safeParse({ state: "member", memberId: id(1), handle: "vera", displayName: "Vera" }).success).toBe(false);
  });

  it("shows stored rows that no command would take today", () => {
    const card = { pageId: id(1), name: "Odd \u202e name 🍷", country: "ES", region: "x".repeat(500), claimed: false };
    expect(PRODUCER_VIEWS.directory.safeParse({ rows: [card], next: null }).success).toBe(true);
    const row = { claimId: id(3), page: { state: "page", pageId: id(1), name: "Bodega" }, statement: "", state: "waiting", at: AT, decidedAt: null };
    expect(PRODUCER_VIEWS.my_claims.safeParse({ rows: [row], next: null }).success).toBe(true);
  });
});

describe("queries", () => {
  it("cover every view, and only take what the view needs", () => {
    const queries = [
      { view: "directory", name: "bod", after: id(1) }, { view: "page", id: id(1) }, { view: "wines", id: id(1) }, { view: "of_wine", id: id(1) }, { view: "mine" }, { view: "my_invites", after: `${AT}_${id(8)}` }, { view: "my_claims" },
      { view: "team", id: id(1) }, { view: "history", id: id(1), after: `${AT} ${id(1)}` }, { view: "claims", state: "waiting" },
    ];
    expect(queries.map(({ view }) => view)).toEqual(Object.keys(PRODUCER_VIEWS));
    for (const query of queries) {
      expect(producerQuerySchema.safeParse(query).success, query.view).toBe(true);
      expect(producerQuerySchema.safeParse({ ...query, accountId: id(4) }).success, query.view).toBe(false);
    }
    for (const query of [{ view: "page" }, { view: "team" }, { view: "claims" }, { view: "directory", name: " " }, { view: "directory", name: "a\u0000" }, { view: "directory", after: "a\u0000" }, { view: "wines", id: id(1), after: "\ud800" }]) {
      expect(producerQuerySchema.safeParse(query).success).toBe(false);
    }
  });
});

describe("refusals", () => {
  it("say the same as People and Safety for the codes they share", () => {
    const shared = { ...PEOPLE_REFUSALS, ...SAFETY_REFUSALS };
    for (const [code, refusal] of Object.entries(PRODUCER_REFUSALS)) if (code in shared) expect(refusal, code).toEqual(shared[code as keyof typeof shared]);
  });

  it("are plain words with a status, and know only their own codes", () => {
    for (const [code, { status, message }] of Object.entries(PRODUCER_REFUSALS)) {
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(message, code).toMatch(/^[A-Z].*\.$/);
      expect(isProducerRefusal(code)).toBe(true);
    }
    for (const code of ["toString", "", "PRODUCER_OOPS"]) expect(isProducerRefusal(code)).toBe(false);
  });

  it("come with an allowance for every action that has one", () => {
    expect(Object.keys(PRODUCER_HOURLY_ALLOWANCES).every((action) => action.startsWith("producer_"))).toBe(true);
    expect(PRODUCER_HOURLY_ALLOWANCES).toEqual({ producer_add: 10, producer_claim: 5, producer_edit: 60, producer_invite: 30, producer_join: 20 });
  });
});
