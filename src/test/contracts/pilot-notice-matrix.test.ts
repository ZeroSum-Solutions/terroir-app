// The kinds of notices, once in SQL and once in the port. The rows are those that supabase/tests/0229_notices.sql holds the database to,
// so a kind that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { NOTICE_KINDS } from "@/domains/pilot/inbox/port";

const suite = readFileSync("supabase/tests/0229_notices.sql", "utf8");
const part = suite.slice(suite.indexOf(" -- kinds\n"), suite.indexOf(" -- end of kinds\n"));
const word = (text: string) => (text === "null" ? null : text.slice(1, -1));

it("the database has the kinds of the port, each with the same rule", () => {
  const rows = [...part.matchAll(/^ \((.+)\)[,;]$/gm)].map(([, row]) => row.split(",").map(word));
  expect(rows).toEqual(Object.entries(NOTICE_KINDS).map(([kind, { by, again, about, opens }]) => [kind, by, again, about, opens]));
  expect(rows).toHaveLength(23);
});
