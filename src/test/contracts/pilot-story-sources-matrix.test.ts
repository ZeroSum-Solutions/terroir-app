// Who finds an entry in a wine's story, once in SQL and once in the fake of the port. The rows are those that supabase/tests/0234_story_sources.sql
// (reviews and posts) and 0244_story_tastings.sql (tastings and lessons) hold the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { audienceSchema, type Audience } from "@/domains/pilot/people/port";
import { FakeStory, type FakeItem, type FakePerson } from "@/domains/pilot/story/fake";

const id = (n: number) => `f2340000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WINE = id(900), ITEM = id(901), PAGE = { state: "page", pageId: id(902), name: "Estate 0234" } as const;
/** As the suite asks them, in the order of its letters. Null is a visitor. */
const READERS = { visitor: null, anybody: 1, follower: 8, writer: 2, muter: 5, blocker: 3, blocked: 4 };
const member = (n: number) => id(100 + n);

function matrix(suite: string): string {
  const text = readFileSync(`supabase/tests/${suite}.sql`, "utf8");
  return text.slice(text.indexOf("-- matrix\n"), text.indexOf("-- end of matrix"));
}
const rows = [...matrix("0234_story_sources").matchAll(/\('(\w+)','(\w+)','(\w+)','([-yox]+)'\)/g)].map(([, ...row]) => row);
/** What nobody owns. All of it is for everyone, but for a tasting of the club alone. */
const shared = [...matrix("0244_story_tastings").matchAll(/\('(\w+)','(\w+)','([-yox]+)'\)/g)].map(([, ...row]) => row);

/** What each state does. A review and a post go with their writer, and a page's post stays. */
const STATES: Record<string, { person?: Partial<FakePerson>; item?: Partial<FakeItem> }> = {
  plain: {}, hidden: { item: { hidden: true } }, withdrawn: { person: { withdrawn: true } }, account_off: { person: { disabled: true } }, left: { person: { closed: true } },
  off_team: { item: { onTeam: false } }, page_hidden: { item: { letsIn: [member(READERS.writer)] } }, page_lost: { item: { letsIn: [] } },
};
/** What each state does to a lesson or a tasting. The fake is told who a page or a club lets in. */
const SHARED_STATES: Record<string, { person?: Partial<FakePerson>; item?: Partial<FakeItem>; covered?: true }> = {
  plain: {}, hidden: STATES.hidden, removed: { item: { deleted: true } }, withdrawn: STATES.withdrawn, account_off: STATES.account_off, left: STATES.left, off_team: {},
  page_hidden: { item: { letsIn: [] } }, page_lost: STATES.page_lost, club_hidden: { item: { letsIn: [] } }, cancelled: { item: { deleted: true } }, covered: { covered: true },
  for_club: { item: { letsIn: [member(READERS.anybody), member(READERS.writer)] } },
};
const AT = "2026-03-06T00:00:00.000000Z";
const shows = (kind: string): FakeItem["shows"] => {
  if (kind === "review") return { kind: "wine_review", halfStars: 8, text: "Cherry.", editedAt: null, byProducer: true };
  if (kind === "tasting") return { kind: "club_event", title: "Six vintages", time: { startsAt: AT, startsLocal: "2026-03-06T01:00", timeZone: "Europe/Paris", endsAt: "2026-03-06T01:30:00.000000Z", endsLocal: "2026-03-06T02:30" } };
  return kind.endsWith("lesson") ? { kind: "lesson", title: "On the hill", summary: "What it is about" } : { kind: "post", text: "We drank it.", photo: null };
};
const SOURCES: Record<string, FakeItem["source"]> = { lesson: { state: "terroir" }, page_lesson: PAGE, page_post: PAGE, tasting: { state: "club", clubId: id(903), name: "Open 0244" } };

it("has a row for each audience that a kind can have, and for each state that can meet it", () => {
  const own = ["review", "post"].flatMap((kind) => [...audienceSchema.options.map((audience) => `${kind}, plain, ${audience}`), ...["hidden", "withdrawn", "account_off", "left"].map((state) => `${kind}, ${state}, everyone`)]);
  const page = [...Object.keys(STATES).map((state) => `page_post, ${state}, everyone`), "page_post, plain, members", "page_post, off_team, members"];
  expect(rows.map((row) => row.slice(0, 3).join(", ")).sort()).toEqual([...own, ...page].sort());
});

it("has a row for each state that a lesson and a tasting can be in", () => {
  const person = ["withdrawn", "account_off", "left"];
  expect(shared.map(([kind, state]) => `${kind}, ${state}`).sort()).toEqual([
    ...["plain", "hidden", "removed"].map((state) => `lesson, ${state}`), ...["plain", "hidden", "removed", ...person, "off_team", "page_hidden", "page_lost"].map((state) => `page_lesson, ${state}`),
    ...["plain", "hidden", "club_hidden", "cancelled", "covered", ...person, "for_club"].map((state) => `tasting, ${state}`),
  ].sort());
});

/** One letter for each reader, as the suites write them. */
async function finds(kind: string, audience: string, { person, item, covered }: (typeof SHARED_STATES)[string]): Promise<string> {
  const story = new FakeStory(), source = SOURCES[kind] ?? null, owned = kind === "review" || kind.endsWith("post");
  for (const n of Object.values(READERS)) if (n !== null) story.join({ accountId: id(n), memberId: member(n), handle: `reader_${n}`, displayName: "Reader", ...(n === READERS.writer ? person : {}) });
  story.follows.add(`${member(READERS.follower)} ${member(READERS.writer)}`);
  story.mutes.add(`${id(READERS.muter)} ${id(READERS.writer)}`);
  story.blocks.add(`${id(READERS.blocker)} ${id(READERS.writer)}`).add(`${id(READERS.writer)} ${id(READERS.blocked)}`);
  story.addWine(WINE, "Estate 0234", "Hill");
  story.put({ id: ITEM, date: AT, wines: [{ wineId: WINE, editionId: null, at: covered ? null : AT }], shows: shows(kind), writer: owned ? member(READERS.writer) : null, source, audience: audience as Audience, ...item });
  const found = await Promise.all(Object.values(READERS).map(async (n) => {
    const read = await story.as(n === null ? null : id(n)).read({ view: "story", wineId: WINE });
    if (!read.ok) return "x";
    const [row] = read.value.rows;
    return row === undefined ? "-" : row.own === null ? "y" : row.own === audience ? "o" : "?";
  }));
  return found.join("");
}
it.each(rows)("%s, %s, %s: the fake says the same as the database", async (kind, state, audience, want) => expect(await finds(kind, audience, STATES[state])).toBe(want));
it.each(shared)("%s, %s: the fake says the same as the database", async (kind, state, want) => expect(await finds(kind, "everyone", SHARED_STATES[state])).toBe(want));
