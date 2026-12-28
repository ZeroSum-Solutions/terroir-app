// What a chat is to its two people and what a message does next, once in SQL and once in the rules of the port. The rows are those that
// supabase/tests/0216_conversations.sql holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { chatState, nextMessage, type Side } from "@/domains/pilot/inbox/port";

const suite = readFileSync("supabase/tests/0216_conversations.sql", "utf8");
const rowsOf = (name: string) => {
  const part = suite.slice(suite.indexOf(` -- ${name}\n`), suite.indexOf(` -- end of ${name}\n`));
  return [...part.matchAll(/\('([yn]{6})',(?:'(\w+)'|null)\)/g)].map(([, facts, answer]) => ({ facts, answer: answer ?? null }));
};
/** Six facts, each yes or no: the reader's side, the other side, and two more. */
const read = (facts: string) => {
  const [joined, left, otherJoined, otherLeft, fifth, sixth] = [...facts].map((letter) => letter === "y");
  const mine: Side = { joined, left }, other: Side = { joined: otherJoined, left: otherLeft };
  return { mine, other, fifth, sixth };
};

describe.each([
  { name: "states", rule: (facts: string) => { const { mine, other, fifth, sixth } = read(facts); return chatState({ mine, other, blocked: fifth, unreachable: sixth }); } },
  { name: "next", rule: (facts: string) => { const { mine, other, fifth, sixth } = read(facts); return nextMessage({ mine, other, takenBack: fifth }, sixth); } },
])("$name", ({ name, rule }) => {
  const rows = rowsOf(name);

  it("has one row for each of the 64 cases", () => {
    expect(rows).toHaveLength(64);
    expect(new Set(rows.map(({ facts }) => facts)).size).toBe(64);
  });

  it.each(rows)("$facts: the rules say the same as the database", ({ facts, answer }) => {
    expect(rule(facts)).toBe(answer);
  });
});

it("a first message goes at once only to somebody who follows the writer", () => {
  expect([nextMessage(null, true), nextMessage(null, false)]).toEqual(["new_chat", "new_request"]);
});
