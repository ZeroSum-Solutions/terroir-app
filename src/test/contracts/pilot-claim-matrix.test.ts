import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { claimCommandSchema, orderHistory, type HistoryEntry } from "@/domains/pilot/bottles/port";

/** The commands and the orders of `supabase/tests/0237_bottle_claims.sql`, tried with the rules of the port. */
const suite = readFileSync("supabase/tests/0237_bottle_claims.sql", "utf8");
const part = (name: string) => suite.slice(suite.indexOf(`\n-- ${name}\n`) + name.length + 5, suite.indexOf(`-- end of ${name}`));
const ids: Record<string, string> = { B: "f2370000-0000-4000-8000-000000000001", E: "f2370000-0000-4000-8000-000000000002" };

const shapes = [...part("shapes").matchAll(/^ \('(.+)',(true|false)\)[,;]$/gm)].map(([, json, fits]) => [json, fits === "true"] as const);

it("finds the commands", () => { expect(shapes.length).toBe(part("shapes").trim().split("\n").length); });

it.each(shapes)("%s", (json, fits) => {
  expect(claimCommandSchema.safeParse(JSON.parse(json.replaceAll(/"([BE])"/g, (_, name: string) => `"${ids[name]}"`))).success).toBe(fits);
});

const orders = [...part("orders").matchAll(/^ \('([^']+)',\$s\$(.+)\$s\$,'([^']+)'\)[,;]$/gm)].map(([, name, story, wants]) => ({ name, story, wants }));
type Claim = Extract<HistoryEntry, { kind: "claim" }>;
const moment = (text: string) => `${text}:00.000000Z`;
const vintage = (vintageYear: number | null) => ({ vintageKind: vintageYear === null ? "unknown" as const : "year" as const, vintageYear });

/** The story as the entries of a history, each with its name. Ids fall as the lines go on, so that no order leans on them. */
function entriesOf(story: string): Map<HistoryEntry, string> {
  const place = { locationId: ids.B, path: ["Cellar"] }, slot = { unitId: ids.B, unitName: "Rack", slotName: "Slot" };
  const recorded = new Map<HistoryEntry, string>([[{ kind: "added", entryId: ids.B, at: moment("2026-03-10T12:00"), count: 1, place, note: "x" }, "added"]]);
  const claims = new Map<string, Claim>();
  let puts = 0, years = 0;
  for (const [index, line] of story.split("; ").entries()) {
    const words = line.split(" "), entryId = `f2370001-0000-4000-8000-${String(900 - index).padStart(12, "0")}`, at = moment(words[0] === "put" || words[0] === "year" ? words[1] : words[words.length - 1]);
    const before = claims.get(words[1]);
    if (words[0] === "put") recorded.set({ kind: "placed", entryId, at, version: words[2] ? 1 : 0, ...slot }, `put${puts += 1}`);
    else if (words[0] === "year") recorded.set({ kind: "year", entryId, at, before: vintage(2020), after: vintage(null) }, `year${years += 1}`);
    else if (words[0] === "backs") claims.set(words[1], { ...before!, takenBackAt: at });
    else claims.set(words[1], { kind: "claim", entryId, at, said: { kind: "gift", when: words[2] === "-" ? null : words[2], source: "memory", confidence: "sure", words: words[1] }, takenBackAt: null,
      earlier: before ? [...before.earlier, { entryId: before.entryId, at: before.at, said: before.said }] : [] });
  }
  return new Map([...recorded, ...[...claims].map(([name, claim]) => [claim, `${name}${claim.earlier.length ? `+${claim.earlier.length}` : ""}${claim.takenBackAt ? "*" : ""}`] as const)]);
}

it("finds the orders", () => { expect(orders.length).toBe(part("orders").trim().split("\n").length); });

it.each(orders)("$name", ({ story, wants }) => {
  const entries = entriesOf(story);
  expect(orderHistory([...entries.keys()].reverse()).map((entry) => entries.get(entry)).join(" ")).toBe(wants);
});
