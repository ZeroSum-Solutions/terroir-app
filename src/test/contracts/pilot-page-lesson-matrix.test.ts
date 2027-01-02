// Who reads, writes, changes and removes the lessons of a producer's page, once in SQL and once in the fake of Learn's port. The rows are those that
// supabase/tests/0243_producer_lessons.sql holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { FakeLearn, type FakeReader } from "@/domains/pilot/learn/fake";
import type { LearnCommand } from "@/domains/pilot/learn/port";
import { mayChange } from "@/domains/pilot/producers/port";

const id = (n: number) => `f2431000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ESTATE = id(101), RIVAL = id(102);
const MIA = 1, WES = 2, TOM = 3, SUE = 4, SAM = 5, LOU = 6, EVE = 7, PAT = 9, KIM = 10;
/** Who it is, and who wrote the lesson that they are asked about. Null is a visitor. */
const PEOPLE: Record<string, { who: number | null; wrote: number }> = {
  writer: { who: WES, wrote: WES }, colleague: { who: TOM, wrote: WES }, manager: { who: MIA, wrote: WES }, suspended_writer: { who: SAM, wrote: SAM },
  suspended_manager: { who: SUE, wrote: WES }, left: { who: LOU, wrote: LOU }, rival: { who: EVE, wrote: WES }, moderator: { who: PAT, wrote: WES },
  member: { who: KIM, wrote: WES }, visitor: { who: null, wrote: WES },
};
const STATES: Record<string, (learn: FakeLearn, lessonId: string) => unknown> = {
  plain: () => null,
  hidden_lesson: (learn, lessonId) => learn.hidden.add(lessonId),
  hidden_page: (learn) => { learn.producers.get(ESTATE)!.hidden = true; },
  // `taken_away` ends the places too, so nobody is on the team any more.
  false_claim: (learn) => { learn.falseTeams.add(id(201)); Object.assign(learn.producers.get(ESTATE)!, { accepted: false, team: {} }); },
  later_team: (learn) => { learn.producers.get(ESTATE)!.teamId = id(203); },
  switched_off: (learn) => { learn.switches.producer_page = false; },
  removed: (learn, lessonId) => ask(learn, MIA, { kind: "remove", lessonId }),
};
const LETTERS: Record<string, string> = { done: "d", unchanged: "u", LEARN_NOT_AUTHOR: "A", SAFETY_NOT_OPEN: "O", SAFETY_SUSPENDED: "S", LEARN_NOT_FOUND: "N" };

const suite = readFileSync("supabase/tests/0243_producer_lessons.sql", "utf8");
const rows = [...suite.slice(suite.indexOf("-- matrix\n"), suite.indexOf("-- end of matrix")).matchAll(/\('(\w+)','(\w+)','([^']+)'\)/g)].map(([, ...row]) => row);

let key = 1000;
async function ask(learn: FakeLearn, who: number, command: LearnCommand): Promise<string> {
  const answer = await learn.as(id(who)).run({ version: 1, accountId: id(who), operationKey: id(key += 1), command });
  return LETTERS[answer.ok ? answer.value.outcome : answer.refusal] ?? "?";
}
const content = (title: string) => ({ title, summary: "What it is about", sections: [{ heading: "One", text: "Words" }], sources: [{ title: "A book", by: "Some Press", url: null }], wines: [] });
const publish = { kind: "publish", author: { kind: "producer", pageId: ESTATE }, content: content("New") } as const;

/** The page with its team, and the lesson, in this state. Each thing that is asked gets a world of its own, as the suite undoes each one. */
async function world(wrote: number, state: string) {
  const learn = new FakeLearn();
  for (const n of [MIA, WES, TOM, SUE, SAM, LOU, EVE, PAT, KIM]) {
    const joins: Partial<FakeReader> = { suspended: n === SUE, moderator: n === PAT };
    learn.join({ accountId: id(n), memberId: id(50 + n), handle: `p${n}`, displayName: `P ${n}`, ...joins });
  }
  const team: Record<string, "manager" | "writer"> = { [id(MIA)]: "manager", [id(WES)]: "writer", [id(TOM)]: "writer", [id(SUE)]: "manager", [id(SAM)]: "writer", [id(LOU)]: "writer" };
  learn.producers.set(ESTATE, { name: "Estate", accepted: true, hidden: false, teamId: id(201), team });
  learn.producers.set(RIVAL, { name: "Rival", accepted: true, hidden: false, teamId: id(202), team: { [id(EVE)]: "manager" } });
  const made = await learn.as(id(wrote)).run({ version: 1, accountId: id(wrote), operationKey: id(99), command: publish });
  if (!made.ok) throw new Error(made.refusal);
  delete team[id(LOU)];
  learn.members.get(id(SAM))!.suspended = true;
  await STATES[state](learn, made.value.lessonId);
  return { learn, lessonId: made.value.lessonId };
}

it("has one row for each person in each state", () => {
  const all = Object.keys(PEOPLE).flatMap((person) => Object.keys(STATES).map((state) => `${person}, ${state}`));
  expect(rows.map(([person, state]) => `${person}, ${state}`).sort()).toEqual(all.sort());
});

it.each(rows)("%s, %s: the fake says the same as the database", async (person, state, want) => {
  const { who, wrote } = PEOPLE[person];
  const first = await world(wrote, state);
  const read = await first.learn.as(who === null ? null : id(who)).read({ view: "lesson", id: first.lessonId });
  const opens = read.ok ? `y${read.value.mine === null ? "-" : read.value.mine.canChange ? "y" : "n"}` : "n-";
  if (who === null) return expect(`${opens}----`).toBe(want);

  const change = async (command: (lessonId: string) => LearnCommand) => {
    const { learn, lessonId } = await world(wrote, state);
    return ask(learn, who, command(lessonId));
  };
  const revised = await change((lessonId) => ({ kind: "revise", lessonId, expectedVersion: 1, note: "Clearer", content: content("Changed") }));
  const removed = await change((lessonId) => ({ kind: "remove", lessonId }));
  const mine = await first.learn.as(id(who)).read({ view: "authoring" });
  const row = mine.ok ? mine.value.rows.find(({ lessonId }) => lessonId === first.lessonId) : undefined;
  expect(opens + revised + removed + (row ? (row.title === null ? "t" : "T") : ".") + (await change(() => publish))).toBe(want);
});

it("lets the same people change a lesson as the rules of the producers' port", () => {
  const roles: Record<string, "manager" | "writer" | null> = { writer: "writer", colleague: "writer", manager: "manager", suspended_writer: "writer", suspended_manager: "manager" };
  for (const [person, state, want] of rows) {
    if (want[0] !== "y" || want[1] === "-") continue;
    const facts = { item: "lesson", role: roles[person] ?? null, wroteIt: PEOPLE[person].who === PEOPLE[person].wrote, sameTeam: state !== "later_team" } as const;
    for (const act of ["change", "delete"] as const) expect(mayChange({ ...facts, act }), `${person}, ${state}`).toBe(want[1] === "y");
  }
});
