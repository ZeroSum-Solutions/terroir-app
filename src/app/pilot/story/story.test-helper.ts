import { act, createElement, useEffect, useState } from "react";
import { vi } from "vitest";

import { FakeStory, type FakeItem } from "@/domains/pilot/story/fake";
import { STORY_REFUSALS, type StoryAnswer, type StoryQuery } from "@/domains/pilot/story/port";
import { mount } from "@/test/render";

import { WinePanel } from "./wine-panel";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Accounts, and the public member id of each. */
export const [ana, bo] = [uuid(1), uuid(2)];
export const member = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
export const [barolo, y2015, y2016] = [uuid(900), uuid(915), uuid(916)];

/** The in-memory port with one invented wine, two people and nothing said yet. */
export function inventedStory() {
  let ids = 9000;
  const story = new FakeStory(() => Date.parse("2026-12-26T12:00:00Z"));
  for (const [accountId, handle, displayName] of [[ana, "ana_test", "Ana Invented"], [bo, "bo_test", "Bo Invented"]]) story.join({ accountId, memberId: member(accountId), handle, displayName });
  story.addWine(barolo, "Invented Estate", "Barolo", { [y2015]: 2015, [y2016]: 2016 });
  const put = (writer: string | null, date: string | null | undefined, shows: FakeItem["shows"], more: Partial<FakeItem> = {}, editionId: string | null = null) => {
    const now = story.stamp();
    return story.put({ id: uuid(++ids), date: date === undefined ? now : date, writer: writer && member(writer), shows, wines: [{ wineId: barolo, editionId, at: now }], ...more });
  };
  return {
    story,
    post: (writer = bo, more?: Partial<FakeItem>, editionId?: string) => put(writer, undefined, { kind: "post", text: "Opened it tonight.", photo: null }, more, editionId),
    review: (more?: Partial<FakeItem>) => put(bo, undefined, { kind: "wine_review", halfStars: 9, text: "Tar and roses.", editedAt: null, byProducer: false }, more, y2015),
    statement: (date: string | null, more?: Partial<FakeItem>) => put(null, date, { kind: "wine_statement", text: "Closed and firm.", rating: 4.1 },
      { source: { state: "outside", source: "Invented Journal", link: "https://journal.example/barolo", confidence: "medium" }, ...more }, y2016),
    tasting: (state: "planned" | "cancelled" = "planned") => put(null, "2027-01-10T18:00:00.000000Z",
      { kind: "club_event", title: "Six from one hill", state, startsLocal: "2027-01-10T19:00", timeZone: "Europe/Rome" }, { source: { state: "club", clubId: uuid(61), name: "Invented Club" } }),
    lesson: () => put(null, undefined, { kind: "lesson", title: "Why it takes time", summary: "What tannin does over the years." }, { source: { state: "terroir" } }),
  };
}

const answered = (answer: StoryAnswer<unknown>, body: (value: unknown) => unknown) => (answer.ok ? Response.json(body(answer.value))
  : Response.json({ code: answer.refusal, message: "From the server." }, { status: STORY_REFUSALS[answer.refusal].status }));

/** The Story route, answered by the in-memory port for the person who is signed in; null is a visitor. `next` answers one read another way. */
export function pretendStory(signedIn: string | null = ana) {
  const invented = inventedStory();
  const server = { ...invented, signedIn, reads: [] as Record<string, string>[], next: [] as (Response | "lost" | Promise<void>)[] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const asked = Object.fromEntries(new URL(url, "http://test").searchParams);
    server.reads.push(asked);
    const other = await server.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other) return other;
    return answered(await invented.story.as(server.signedIn).read(asked as StoryQuery), (body) => ({ version: 1, accountId: server.signedIn, view: asked.view, body }));
  }));
  return server;
}

/** Lets every read that is on its way arrive. */
export async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}

/** The panel as the wine page shows it. Another vintage keeps it on the page. */
export async function openPanel(accountId: string | null = ana, editionId: string | null = null) {
  let choose = (_editionId: string | null) => {};
  function Page() {
    const [chosen, setChosen] = useState(editionId);
    useEffect(() => { choose = setChosen; }, []);
    return createElement(WinePanel, { wineId: barolo, editionId: chosen, accountId });
  }
  const page = await mount(createElement(Page));
  await settle();
  return { page, choose: (next: string | null) => act(async () => { choose(next); }) };
}
