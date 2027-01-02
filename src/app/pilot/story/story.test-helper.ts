import { act, createElement, useEffect, useState } from "react";
import { vi } from "vitest";

import { FakeStory, type FakeItem } from "@/domains/pilot/story/fake";
import { STORY_REFUSALS, type StoryAnswer, type StoryCommand, type StoryQuery, type StoryRequest } from "@/domains/pilot/story/port";
import { click, mount } from "@/test/render";

import { wineAddress } from "../wines/wines-api";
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
    tasting: () => put(null, "2027-01-10T18:00:00.000000Z", {
      kind: "club_event", title: "Six from one hill",
      time: { startsAt: "2027-01-10T18:00:00.000000Z", startsLocal: "2027-01-10T19:00", timeZone: "Europe/Rome", endsAt: "2027-01-10T20:00:00.000000Z", endsLocal: "2027-01-10T21:00" },
    }, { source: { state: "club", clubId: uuid(61), name: "Invented Club" } }),
    lesson: () => put(null, undefined, { kind: "lesson", title: "Why it takes time", summary: "What tannin does over the years." }, { source: { state: "terroir" } }),
  };
}

const answered = (answer: StoryAnswer<unknown>, body: (value: unknown) => unknown) => (answer.ok ? Response.json(body(answer.value))
  : Response.json({ code: answer.refusal, message: "From the server." }, { status: STORY_REFUSALS[answer.refusal].status }));

/**
 * The account route and the Story route, answered by the in-memory port for the person who is signed in; null is a visitor. `next` answers one read
 * another way, and `nextSent` one command.
 */
export function pretendStory(signedIn: string | null = ana) {
  const invented = inventedStory();
  const server = { ...invented, signedIn, reads: [] as Record<string, string>[], next: [] as (Response | "lost" | Promise<Response | "lost" | void>)[], sent: [] as StoryCommand[], nextSent: [] as (Response | "lost" | "saved but lost" | Promise<void>)[] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === "/api/pilot/account") return server.signedIn === null ? new Response(null, { status: 401 }) : Response.json({ accountId: server.signedIn, email: null });
    if (init.method === "POST") {
      const request = JSON.parse(init.body as string) as StoryRequest;
      server.sent = [...server.sent, request.command];
      const other = await server.nextSent.shift();
      if (other instanceof Response) return other;
      if (other === "lost") throw new TypeError("Failed to fetch");
      const answer = await invented.story.as(server.signedIn).run(request);
      if (other === "saved but lost") throw new TypeError("Failed to fetch");
      return answered(answer, (value) => value);
    }
    const asked = Object.fromEntries(new URL(url, "http://test").searchParams);
    server.reads = [...server.reads, asked];
    const other = await server.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other) return other;
    return answered(await invented.story.as(server.signedIn).read(asked as StoryQuery), (body) => ({ version: 1, accountId: server.signedIn, view: asked.view, body }));
  }));
  return server;
}

/** Something that stays on its way until `go` is called: `next = [late.held]`. */
export function heldBack() {
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  return { held, go: async () => { await act(async () => { go(); }); await settle(); } };
}

/** Lets every read that is on its way arrive. */
export async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}

/** A link, which makes a new place in the browser's history. */
export const follow = (editionId: string | null) => window.history.pushState(null, "", wineAddress({ wineId: barolo, editionId }));
/** The panel as the wine page shows it, for who opens the wine anew. Another vintage keeps it on the page. */
export async function openPanel(accountId: string | null = ana, editionId: string | null = null) {
  follow(editionId);
  return drawPanel(accountId, editionId);
}
/** The panel at the place in the browser's history where the browser is. */
export async function drawPanel(accountId: string | null = ana, editionId: string | null = null) {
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

export const button = (words: string) => [...document.querySelectorAll("button")].find((one) => one.textContent === words);
export const press = async (words: string) => { await click(button(words)!); await settle(); };
/** Another field on the page, where the reader has gone on. */
export const otherField = () => document.querySelector("textarea") ?? document.body.appendChild(document.createElement("textarea"));
/** A browser takes the focus from a button that is disabled. This DOM leaves it there, and its `blur` does nothing then. */
export const loseFocus = () => { otherField().focus(); otherField().blur(); };
/** Safari gives the focus of a press on a button to the block around it that can have it, as the page's layout has one. */
export const focusAround = () => { const around = document.querySelector<HTMLElement>("body > div")!; around.tabIndex = -1; around.focus(); };
/** Presses each link to another page of Terroir while the page has something that isn't saved. Says where each one asked to go, and fails when one left all the same. */
export async function askedToLeave(): Promise<string[]> {
  const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="/pilot"]')];
  const refuse = vi.fn((event: Event) => event.preventDefault());
  window.addEventListener("terroir:workspace-navigation", refuse);
  let left: boolean[] = [];
  await act(async () => { left = links.map((link) => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))); });
  window.removeEventListener("terroir:workspace-navigation", refuse);
  if (left.includes(true)) throw new Error(`left without asking: ${links[left.indexOf(true)].textContent}`);
  return refuse.mock.calls.map(([event]) => (event as CustomEvent<{ destination: string }>).detail.destination);
}
/** What a screen reader is told without asking. */
export const said = () => [...document.querySelectorAll('[role="status"]')].map((one) => one.textContent).join(" ");
/** The date lines of what is new. */
export const marks = () => [...document.querySelectorAll("[data-new]")];

/** Ana watches the wine, and then others say something about it. */
export async function watched(...after: ((server: ReturnType<typeof pretendStory>) => void)[]) {
  const server = pretendStory();
  await server.story.as(ana).run({ version: 1, accountId: ana, operationKey: uuid(1), command: { kind: "watch", wineId: barolo } });
  after.forEach((say) => say(server));
  return server;
}
