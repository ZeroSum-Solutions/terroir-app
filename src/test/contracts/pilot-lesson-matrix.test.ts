// Who reads and finishes a lesson, once in SQL and once in the fake of the port. The rows are those that supabase/tests/0217_lessons.sql
// holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { FakeLearn, type FakeReader } from "@/domains/pilot/learn/fake";
import type { LearnCommand } from "@/domains/pilot/learn/port";

const id = (n: number) => `f2170000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WRITER = 1, READER = 2;
/** Null is a visitor. A block between two people and a consent that was taken back change nothing here: a lesson is Terroir's, for everyone. */
const READERS: Record<string, { account: number | null; joins?: Partial<FakeReader> }> = {
  writer: { account: WRITER }, moderator: { account: READER, joins: { moderator: true } }, member: { account: READER, joins: {} },
  blocked: { account: READER, joins: {} }, withdrawn: { account: READER, joins: { consented: false } },
  suspended: { account: READER, joins: { moderator: true, suspended: true } }, old_age: { account: READER, joins: { ageConfirmed: false } },
  not_joined: { account: READER }, visitor: { account: null },
};
const STATES = ["plain", "hidden", "removed", "revised", "unknown"];

const suite = readFileSync("supabase/tests/0217_lessons.sql", "utf8");
const rows = [...suite.slice(suite.indexOf("-- matrix\n"), suite.indexOf("-- end of matrix")).matchAll(/\('(\w+)','(\w+)','([^']+)','(\w+)'\)/g)].map(([, ...row]) => row);

it("looks the wines of a lesson up once, so that one hidden meanwhile is refused or kept, never dropped", () => {
  const sql = readFileSync("supabase/migrations/0243_producer_lessons.sql", "utf8");
  const body = sql.slice(sql.indexOf("create or replace function public.write_lesson("));
  const looks = body.slice(0, body.indexOf("end $$;")).split(";").filter((statement) => /lesson_wines_(?:now|unseen)\(/.test(statement));
  expect(looks).toHaveLength(1);
  expect(looks[0].match(/lesson_wines_(?:now|unseen)\(/g)).toHaveLength(4);
});

it("has one row for each reader in each state", () => {
  const all = Object.keys(READERS).flatMap((reader) => STATES.map((state) => `${reader}, ${state}`));
  expect(rows.map(([reader, state]) => `${reader}, ${state}`).sort()).toEqual(all.sort());
});

it.each(rows)("%s, %s: the fake says the same as the database", async (reader, state, opens, finishes) => {
  const learn = new FakeLearn();
  let key = 100;
  const run = (account: number, command: LearnCommand) => learn.as(id(account)).run({ version: 1, accountId: id(account), operationKey: id(key += 1), command });
  learn.join({ accountId: id(WRITER), memberId: id(11), handle: "writer", displayName: "Writer", moderator: true });
  const { account, joins } = READERS[reader];
  if (joins) learn.join({ accountId: id(READER), memberId: id(12), handle: "reader", displayName: "Reader", ...joins });

  const content = { title: "A lesson", summary: "What it is about", sections: [{ heading: "One", text: "Words" }], sources: [{ title: "A book", by: "Some Press", url: null }], wines: [] };
  const made = await run(WRITER, { kind: "publish", author: { kind: "terroir" }, content });
  if (!made.ok) throw new Error(made.refusal);
  const { lessonId } = made.value;
  if (state === "hidden") learn.hidden.add(lessonId);
  if (state === "removed") await run(WRITER, { kind: "remove", lessonId });
  if (state === "revised") await run(WRITER, { kind: "revise", lessonId, expectedVersion: 1, note: "Clearer", content: { ...content, title: "Changed" } });
  const asked = state === "unknown" ? id(99) : lessonId;

  const read = await learn.as(account === null ? null : id(account)).read({ view: "lesson", id: asked });
  expect(read.ok ? [read.value.version, read.value.mine?.canChange].filter((part) => part !== undefined).join(" ") : read.refusal).toBe(opens);
  const command = { kind: "finish", lessonId: asked, version: 1 } as const;
  const finished = account === null ? await learn.as(null).run({ version: 1, accountId: id(READER), operationKey: id(90), command }) : await run(account, command);
  expect(finished.ok ? finished.value.outcome : finished.refusal).toBe(finishes);
});
