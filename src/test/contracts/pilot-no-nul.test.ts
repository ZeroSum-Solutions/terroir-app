// The database takes no NUL in a text. A lane that lets one through fails there, and the person is told to try again later. So every
// text in a question or a command of a lane's port is tried with one in it, also in a lane that comes later.
import { expect, it } from "vitest";
import { z } from "zod";

import { safetyQuerySchema } from "@/app/api/pilot/safety/safety-reads";

const PORTS = import.meta.glob<Record<string, unknown>>("/src/domains/pilot/*/port.ts", { eager: true });
/** A password goes to Auth, which keeps a digest of it. It is in no text of the database. */
const PASSWORDS = ["people peopleCommandSchema create_account.password", "people peopleCommandSchema delete_account.currentPassword", "people memberCommandSchema delete_account.currentPassword"];

/** At least one that each text in the ports takes: another reason to refuse it would hide that the NUL is let through. */
const SOUND = ["x", "abc", "a b", "next 1", "2019", "FR", "EUR", "0a1b2c3d-0000-4000-8000-0000000000aa", "2026-12-26T10:00:00.000000Z", "2026-12-26T19:30", "2026-12-26", "Europe/Paris", "ann@example.test", "https://example.test/a", "a".repeat(20), "a".repeat(64)];
/** With a NUL put in at each place, and in place of each character, for a text whose length is fixed. */
const spoil = (text: string) => Array.from({ length: text.length + 1 }, (_, at) => [0, 1].map((gone) => `${text.slice(0, at)}\u0000${text.slice(at + gone)}`)).flat();

type Def = { type: string; in: unknown; out: unknown; shape: Record<string, unknown>; options: unknown[]; items: unknown[]; element: unknown; innerType: unknown; values?: string[]; entries?: Record<string, string> };
const defOf = (schema: unknown) => (schema as { _zod: { def: Def } })._zod.def;
/** What a chain of steps starts with. */
const startOf = (schema: unknown): string => defOf(schema).type === "pipe" ? startOf(defOf(schema).in) : defOf(schema).type;
/** Every text in a schema, each with where it stands. A kind of schema that isn't here stops the test: nobody knows what it lets through. */
function textsIn(schema: unknown, at = ""): [at: string, text: z.core.$ZodType][] {
  const { type, shape, options, items, element, innerType } = defOf(schema);
  switch (type) {
    case "string": return [[at, schema as z.core.$ZodType]];
    case "pipe": {
      if (startOf(schema) === "string") return [[at, schema as z.core.$ZodType]];
      const { in: first, out: last } = defOf(schema);
      return textsIn(startOf(schema) === "transform" ? last : first, at);
    }
    case "object": {
      const named = shape.view ?? shape.kind, { values, entries } = named ? defOf(named) : {};
      const name = (values ?? Object.values(entries ?? {})).join("|") || at;
      return Object.entries(shape).flatMap(([key, value]) => textsIn(value, `${name}.${key}`));
    }
    case "union": return options.flatMap((option) => textsIn(option, at));
    case "tuple": return items.flatMap((item) => textsIn(item, at));
    case "array": return textsIn(element, at);
    case "optional": case "nullable": case "readonly": return textsIn(innerType, at);
    case "literal": case "enum": case "number": case "boolean": case "null": return [];
    default: throw new Error(`Say here what a "${type}" holds: ${at}`);
  }
}
const taken = (text: z.core.$ZodType) => SOUND.filter((sound) => z.safeParse(text, sound).success);
/** Whether one of them comes out with its NUL. */
const letsThrough = (text: z.core.$ZodType) => ["\u0000", ...taken(text).flatMap(spoil)].some((spoilt) => {
  const { success, data } = z.safeParse(text, spoilt);
  return success && JSON.stringify(data).includes("\\u0000");
});

const lanes = Object.entries(PORTS).map(([path, port]) => {
  const lane = path.split("/").at(-2)!;
  return { lane, schemas: Object.entries(lane === "safety" ? { ...port, safetyQuerySchema } : port).filter(([name]) => /(?:Query|Command)Schema$/.test(name)) };
});

it("knows the question of every lane", () => {
  expect(lanes.length).toBeGreaterThan(14);
  expect(lanes.filter(({ schemas }) => !schemas.some(([name]) => name.endsWith("QuerySchema"))).map(({ lane }) => lane)).toEqual([]);
});

it("lets no NUL through in a question or a command, apart from a password", () => {
  const texts = lanes.flatMap(({ lane, schemas }) => schemas.flatMap(([name, schema]) => textsIn(schema).map(([at, text]) => ({ at: `${lane} ${name} ${at}`, text }))));
  expect(texts.length).toBeGreaterThan(300);
  expect(texts.filter(({ text }) => !taken(text).length).map(({ at }) => at), "give a text that it takes in SOUND").toEqual([]);
  expect([...new Set(texts.filter(({ text }) => letsThrough(text)).map(({ at }) => at))].sort()).toEqual(PASSWORDS.toSorted());
});
