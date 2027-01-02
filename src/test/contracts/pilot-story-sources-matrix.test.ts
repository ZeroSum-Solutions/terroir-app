// Who finds a review or a post in a wine's story, once in SQL and once in the fake of the port. The rows are those that
// supabase/tests/0234_story_sources.sql holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { audienceSchema, type Audience } from "@/domains/pilot/people/port";
import { FakeStory, type FakeItem, type FakePerson } from "@/domains/pilot/story/fake";

const id = (n: number) => `f2340000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WINE = id(900), ITEM = id(901), PAGE = { state: "page", pageId: id(902), name: "Estate 0234" } as const;
/** As the suite asks them, in the order of its letters. Null is a visitor. */
const READERS = { visitor: null, anybody: 1, follower: 8, writer: 2, muter: 5, blocker: 3, blocked: 4 };
const member = (n: number) => id(100 + n);

const suite = readFileSync("supabase/tests/0234_story_sources.sql", "utf8");
const rows = [...suite.slice(suite.indexOf("-- matrix\n"), suite.indexOf("-- end of matrix")).matchAll(/\('(\w+)','(\w+)','(\w+)','([-yox]+)'\)/g)].map(([, ...row]) => row);

/** What each state does. A review and a post go with their writer, and a page's post stays. */
const STATES: Record<string, { person?: Partial<FakePerson>; item?: Partial<FakeItem> }> = {
  plain: {}, hidden: { item: { hidden: true } }, withdrawn: { person: { withdrawn: true } }, account_off: { person: { disabled: true } }, left: { person: { closed: true } },
  off_team: { item: { onTeam: false } }, page_hidden: { item: { letsIn: [member(READERS.writer)] } }, page_lost: { item: { letsIn: [] } },
};
const shows = (kind: string): FakeItem["shows"] =>
  kind === "review" ? { kind: "wine_review", halfStars: 8, text: "Cherry.", editedAt: null, byProducer: true } : { kind: "post", text: "We drank it.", photo: null };

it("has a row for each audience that a kind can have, and for each state that can meet it", () => {
  const own = ["review", "post"].flatMap((kind) => [...audienceSchema.options.map((audience) => `${kind}, plain, ${audience}`), ...["hidden", "withdrawn", "account_off", "left"].map((state) => `${kind}, ${state}, everyone`)]);
  const page = [...Object.keys(STATES).map((state) => `page_post, ${state}, everyone`), "page_post, plain, members", "page_post, off_team, members"];
  expect(rows.map((row) => row.slice(0, 3).join(", ")).sort()).toEqual([...own, ...page].sort());
});

it.each(rows)("%s, %s, %s: the fake says the same as the database", async (kind, state, audience, want) => {
  const story = new FakeStory(), { person, item } = STATES[state];
  for (const n of Object.values(READERS)) if (n !== null) story.join({ accountId: id(n), memberId: member(n), handle: `reader_${n}`, displayName: "Reader", ...(n === READERS.writer ? person : {}) });
  story.follows.add(`${member(READERS.follower)} ${member(READERS.writer)}`);
  story.mutes.add(`${id(READERS.muter)} ${id(READERS.writer)}`);
  story.blocks.add(`${id(READERS.blocker)} ${id(READERS.writer)}`).add(`${id(READERS.writer)} ${id(READERS.blocked)}`);
  story.addWine(WINE, "Estate 0234", "Hill");
  const at = story.stamp();
  story.put({ id: ITEM, date: at, wines: [{ wineId: WINE, editionId: null, at }], shows: shows(kind), writer: member(READERS.writer), source: kind === "page_post" ? PAGE : null, audience: audience as Audience, ...item });
  const finds = await Promise.all(Object.values(READERS).map(async (n) => {
    const read = await story.as(n === null ? null : id(n)).read({ view: "story", wineId: WINE });
    if (!read.ok) return "x";
    const [row] = read.value.rows;
    return row === undefined ? "-" : row.own === null ? "y" : row.own === audience ? "o" : "?";
  }));
  expect(finds.join("")).toBe(want);
});
