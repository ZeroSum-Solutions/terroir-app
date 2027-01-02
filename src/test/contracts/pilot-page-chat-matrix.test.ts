// What a chat with a producer's page is to both sides, once in SQL and once in Inbox's port. The rows are those that supabase/tests/0246_page_chats.sql
// holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { asPageTargetSchema, closedRefusal, isKeptFromPage, pageTargetSchema, personsPageChat, teamsPageChat, type PageChatFacts, type PageChatState } from "@/domains/pilot/inbox/pages";

const suite = readFileSync("supabase/tests/0246_page_chats.sql", "utf8");
const migration = readFileSync("supabase/migrations/0246_page_chats.sql", "utf8");
const rows = suite.slice(suite.indexOf("\n-- matrix\n") + 11, suite.indexOf("-- end of matrix")).split("\n").filter(Boolean)
  .map((line) => line.match(/^ \('([a-z ]*)','([^']+)','([^']+)','([A-Za-z ]+)'\),?$/)!.slice(1));

/** What was, in words, as the facts that the port asks for. The writer's message came before all of it. */
function factsOf(words: string) {
  const happened = words.split(" "), is = (...some: string[]) => some.some((word) => happened.includes(word)), at = (word: string) => happened.indexOf(word);
  const withdrawn = is("withdrawn"), blocked = is("blocked", "blocks"), came = at("came");
  const facts: PageChatFacts = {
    sameTeam: !is("later", "false"), hidden: is("hidden"), left: is("left", "closed"), unreachable: is("withdrawn", "off", "closed"),
    joinedTeam: is("joined"), answered: is("answered"), readable: !is("withdrawn", "deleted", "struck"),
  };
  const reader = { role: is("removed", "false") ? null : "writer" as const, isPerson: false, blocked };
  const ends = ["withdrawn", "blocked", "blocks"].map(at).filter((place) => place >= 0);
  const toTeam = { reader: "team" as const, ...reader, sameTeam: facts.sameTeam, suspended: false, withdrawn, hadIt: ends.every((end) => came < end) };
  const toPerson = { reader: "person" as const, left: is("left"), taken: is("false") || (is("hidden") && !is("joined")) };
  return { is, facts, reader, toTeam, toPerson };
}
const said = (state: PageChatState | null, refusal: string) => `${state ?? "none"} ${state === null ? "INBOX_NOT_FOUND" : state === "closed" ? refusal : "ok"}`;

it("has enough rows, each of them once", () => {
  expect(rows.length).toBeGreaterThan(45);
  expect(new Set(rows.map(([words]) => words)).size).toBe(rows.length);
});

it.each(rows)("a chat where this happened: %s", (words, person, team, received) => {
  const { is, facts, reader, toTeam, toPerson } = factsOf(words), canAsk = !is("off", "closed");
  const persons = said(personsPageChat(facts), closedRefusal(facts, "person"));
  expect(canAsk ? (is("withdrawn") ? persons.replace(/ .*/, " -") : persons) : "-").toBe(person);
  expect(said(teamsPageChat(facts, reader), closedRefusal(facts, "team"))).toBe(team);
  const kept = [!is("deleted", "struck") && isKeptFromPage(toTeam) ? "First" : null, canAsk && is("answered") && isKeptFromPage(toPerson) ? "Second" : null];
  expect(kept.filter(Boolean).join(" ") || "none").toBe(received);
});

it("asks for the fields of the port's targets, and no others", () => {
  for (const [kind, schema] of [["page", pageTargetSchema], ["as_page", asPageTargetSchema]] as const) {
    expect(migration).toContain(`when '${kind}' then goes-array[${Object.keys(schema.shape).map((name) => `'${name}'`).join(",")}]='{}'`);
  }
});
