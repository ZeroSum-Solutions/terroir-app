// Who writes, changes and deletes as a producer's page, once in SQL and once in the rules of the producers' port. The rows are those that
// supabase/tests/0232_producer_posts.sql holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { mayChange, PAGE_ACTS, pageActRefusal, PRODUCER_ROLES, type ProducerRole } from "@/domains/pilot/producers/port";

const suite = readFileSync("supabase/tests/0232_producer_posts.sql", "utf8");
const rows = (name: string) =>
  [...suite.slice(suite.indexOf(`-- ${name}\n`), suite.indexOf(`-- end of ${name}`)).matchAll(/\(('[^']*'(?:,'[^']*')*)\)[,;]/g)].map(([, row]) => row.slice(1, -1).split("','"));
const ROLES = [...PRODUCER_ROLES, "none"];
const roleOf = (role: string) => (role === "none" ? null : (role as ProducerRole));
const LETTERS = { PRODUCER_NOT_FOUND: "N", PRODUCER_NOT_ON_TEAM: "T", PRODUCER_MANAGERS_ONLY: "M", PRODUCER_HIDDEN: "H", SAFETY_NOT_OPEN: "S" } as Record<string, string>;

it("has a row for each page, switch and role, and for each person and post", () => {
  // Nobody has a role on a page that isn't there.
  const acts = ["visible", "hidden", "missing"].flatMap((page) => ["on", "off"].flatMap((open) => (page === "missing" ? ["none"] : ROLES).map((role) => `${page}, ${open}, ${role}`)));
  expect(rows("acts").map((row) => row.slice(0, 3).join(", ")).sort()).toEqual(acts.sort());
  const parts = ROLES.flatMap((role) => ["wrote", "other"].flatMap((wrote) => ["same", "earlier"].map((team) => `${role}, ${wrote}, ${team}`)));
  expect(rows("parts").map((row) => row.slice(0, 3).join(", ")).sort()).toEqual(parts.sort());
});

it("asks for the acts in the order of the port", () => {
  expect(suite).toContain(`unnest(array[${PAGE_ACTS.map((act) => `'${act}'`).join(",")}]) with ordinality a(act,o)`);
});

it.each(rows("acts"))("a page that is %s, switched %s, and somebody with the role %s: the rules say the same", (page, open, role, want) => {
  const said = PAGE_ACTS.map((act) => pageActRefusal({ page: page as "visible" | "hidden" | "missing", switchedOn: open === "on", role: roleOf(role), act }));
  expect(said.map((refusal) => (refusal === null ? "." : LETTERS[refusal])).join("")).toBe(want);
});

it.each(rows("parts"))("%s, %s, %s team: the rules say the same", (role, wrote, team, changes, deletes) => {
  const may = (act: "change" | "delete") => (mayChange({ item: "post", act, role: roleOf(role), wroteIt: wrote === "wrote", sameTeam: team === "same" }) ? "y" : "n");
  expect([may("change"), may("delete")]).toEqual([changes, deletes]);
});
