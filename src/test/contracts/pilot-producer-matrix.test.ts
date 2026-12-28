// What a producer's name is, and who opens, runs and changes a page: once in SQL and once in the port and its fake. The rows are those
// that supabase/tests/0220_producer_pages.sql holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { FakeProducers } from "@/domains/pilot/producers/fake";
import { producerCommandSchema, producerNameKey, producerNameSchema, type ProducerCommand } from "@/domains/pilot/producers/port";

const suite = readFileSync("supabase/tests/0220_producer_pages.sql", "utf8");
const part = (name: string) => suite.slice(suite.indexOf(`-- ${name}\n`), suite.indexOf(`-- end of ${name}`));
const STRINGS = String.raw`'((?:[^'])*)'`;
const names = [...part("names").matchAll(new RegExp(`\\(${STRINGS},${STRINGS},'(true|false)'\\)`, "gu"))].map(([, raw, key, good]) => [JSON.parse(raw), JSON.parse(key), good === "true"] as [string, string, boolean]);
const rows = [...part("matrix").matchAll(/\('(\w+)','(\w+)','([^']+)','(\w+)','(\w+)'\)/g)].map(([, ...row]) => row);

describe("a producer's name", () => {
  it("has every row of the suite here", () => {
    expect(names).toHaveLength(part("names").split("\n").filter((line) => line.startsWith(" (")).length);
    expect(names.length).toBeGreaterThan(40);
  });
  it.each(names)("%j has the same key, and is allowed or not, on both sides", (raw, key, good) => {
    expect(producerNameKey(raw)).toBe(key);
    expect(producerNameSchema.safeParse(raw).success).toBe(good);
  });
});

it("takes back the kept answers of every command, and of no other", () => {
  const down = readFileSync("supabase/migrations/down/0220_producer_pages.down.sql", "utf8");
  const [, listed] = down.match(/delete from member_internal\.requests where kind in \(([^)]*)\)/)!;
  const kinds = producerCommandSchema.options.map((option) => `producer_${option.shape.kind.value}`);
  expect([...listed.matchAll(/'(\w+)'/g)].map(([, kind]) => kind).sort()).toEqual(kinds.sort());
});

type Standing = Parameters<FakeProducers["setStanding"]>[1];
/** `team`: they run the page or did. Null is a visitor. */
const READERS: Record<string, { joins: boolean; team?: "manager" | "writer" | "removed"; standing?: Standing; blocked?: true } | null> = {
  manager: { joins: true, team: "manager" }, writer: { joins: true, team: "writer" }, removed: { joins: true, team: "removed" },
  suspended_manager: { joins: true, team: "manager", standing: { suspended: true } }, old_age_manager: { joins: true, team: "manager", standing: { ageConfirmed: false } },
  blocked: { joins: true, blocked: true }, moderator: { joins: true, standing: { moderator: true } }, withdrawn: { joins: true, standing: { consented: false } },
  not_joined: { joins: false }, visitor: null,
};
const STATES = ["shown", "hidden", "unclaimed", "unknown"];

describe("who may do what with a page", () => {
  it("has one row for each reader in each state", () => {
    const all = Object.keys(READERS).flatMap((reader) => STATES.map((state) => `${reader}, ${state}`));
    expect(rows.map(([reader, state]) => `${reader}, ${state}`).sort()).toEqual(all.sort());
  });

  it.each(rows)("%s, %s: the fake says the same as the database", async (reader, state, opens, runs, saves) => {
    const world = new FakeProducers(), who = READERS[reader];
    const run = async (accountId: string, command: ProducerCommand) => {
      const answer = await world.as(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
      if (!answer.ok) throw new Error(answer.refusal);
      return answer.value;
    };
    const [boss, mod] = [await world.join("boss"), await world.join("mod")];
    await world.setStanding(mod.accountId, { moderator: true });
    const { pageId } = await run(boss.accountId, { kind: "add_page", name: "An Estate", country: "FR" });
    const { pageId: free } = await run(boss.accountId, { kind: "add_page", name: "Another Estate", country: "FR" });
    const { claimId } = await run(boss.accountId, { kind: "claim", pageId, statement: "I work there." });
    await run(mod.accountId, { kind: "decide_claim", claimId: claimId!, accept: true, note: "It fits.", claimsSeen: 1 });

    const me = who?.joins ? await world.join("reader") : { accountId: crypto.randomUUID(), memberId: "" };
    if (who?.team) {
      await run(boss.accountId, { kind: "invite", pageId, memberId: me.memberId, role: who.team === "manager" ? "manager" : "writer" });
      await run(me.accountId, { kind: "answer_invite", pageId, accept: true });
      if (who.team === "removed") await run(boss.accountId, { kind: "remove_member", pageId, memberId: me.memberId });
    }
    if (who?.blocked) await world.block(boss.accountId, me.accountId);
    if (who?.standing) await world.setStanding(me.accountId, who.standing);
    if (state === "hidden") await world.setHidden(pageId, true);

    const id = state === "unknown" ? crypto.randomUUID() : state === "unclaimed" ? free : pageId;
    const port = world.as(who === null ? null : me.accountId);
    const opened = await port.read({ view: "page", id });
    expect(opened.ok ? ["opens", opened.value.me?.role].filter(Boolean).join(" as ") : opened.refusal).toBe(opens);
    const team = await port.read({ view: "team", id });
    expect(team.ok ? team.value.role : team.refusal).toBe(runs);
    const saved = await port.run({
      version: 1, accountId: me.accountId, operationKey: crypto.randomUUID(),
      command: { kind: "save_page", pageId: id, expectedVersion: 1, name: state === "unclaimed" ? "Another Estate" : "An Estate", region: "A valley", about: null },
    });
    expect(saved.ok ? saved.value.outcome : saved.refusal).toBe(saves);
  });
});
