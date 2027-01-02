import { act, type ReactElement } from "react";
import { afterEach, beforeEach, expect, vi, type MockInstance } from "vitest";

import type { BottlesRead, HistoryEntry } from "@/domains/pilot/bottles/port";
import { createMarketWorld, type MarketWorld } from "@/domains/pilot/market/fake";
import { asOnPage, type Short } from "@/domains/pilot/market/fixtures.test-helper";
import { MARKET_REFUSALS, MARKET_TERMS, type MarketAnswer, type MarketCommand, type MarketQuery, type MarketRequest, type MarketResult } from "@/domains/pilot/market/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Two members. */
export const [sam, bea] = [uuid(1), uuid(2)];
export const terrasses = { wineId: uuid(700), editionId: uuid(701), producer: "Clos Exemple", name: "Les Terrasses", vintage: 2019, style: "red" };

/** `saved but lost`: the port carries it out and the answer never comes. `null`: the port answers after all. */
type Answer = Response | "lost" | "saved but lost" | null;

const turns = async (count: number) => { for (let turn = 0; turn < count; turn += 1) await new Promise((done) => setTimeout(done)); };
const answered = (answer: MarketAnswer<unknown>, body: (value: unknown) => unknown = (value) => value) => (answer.ok ? Response.json(body(answer.value))
  : Response.json({ code: answer.refusal, message: "From the server." }, { status: MARKET_REFUSALS[answer.refusal].status }));

const CELLAR = { locationId: uuid(20), path: ["Hall cupboard"] };
type OwnBottle = BottlesRead<"bottle">["bottle"];
const ownBottle = (bottleId: string): OwnBottle => ({
  bottleId, wine: { producerName: "Clos Exemple", wineName: "Les Terrasses", vintageKind: "year", vintageYear: 2019 }, capacityMl: 750, state: { status: "sealed", remainingMl: 750, version: 0 },
  gone: false, canService: true, place: CELLAR, slot: null, page: null,
});
/** What a listing copies of some lines. Only what an owner said has words and says how sure they are. */
export type Copies = { kind: string; source: string; when: string | null; words: string | null; confidence: string | null }[];
/** A bottle's private history as Bottles reads it to its owner, with what a listing never copies: a place, a note and a number of bottles. */
export const entriesOf = (ids: string[], copies: Copies) => copies.map((said, index) => (said.confidence === null
  ? { kind: said.kind, entryId: ids[index], at: `${said.when}T21:14:03.000000Z`, count: 6, place: CELLAR, note: "Behind the coats" }
  : { kind: "claim", entryId: ids[index], at: "2026-12-01T08:00:00.000000Z", said, takenBackAt: null, earlier: [] }) as HistoryEntry);

/**
 * The account and Market routes, answered by the in-memory port for the person who is signed in; null is nobody. `next` answers one command another way, and `nextRead` one read.
 * Bottles' route gives `past`, the history of a bottle, `pastPage` lines at a time. `nextPast` answers one read of it another way.
 */
export async function pretendMarket(signedIn: string | null = sam) {
  const time = { now: Date.parse("2026-12-26T12:00:00Z") };
  const world = createMarketWorld(() => time.now);
  for (const [accountId, name] of [[sam, "Sam Sample"], [bea, "Bea Sample"]]) await world.addMember(name, accountId);
  const server = { world, time, signedIn, sent: [] as MarketRequest[], next: [] as (Answer | Promise<Answer>)[], reads: [] as string[], nextRead: [] as (Answer | Promise<Answer>)[],
    past: new Map<string, HistoryEntry[]>(), pastPage: 100, nextPast: [] as (Answer | Promise<Answer>)[] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === "/api/pilot/account") return server.signedIn === null ? new Response(null, { status: 401 }) : Response.json({ accountId: server.signedIn, email: null });
    if (url.startsWith("/api/pilot/bottles?")) {
      const other = await server.nextPast.shift(), asked = new URL(url, "http://test").searchParams, bottleId = asked.get("id")!, from = Number(asked.get("after") ?? 0), to = from + server.pastPage;
      if (other === "lost") throw new TypeError("Failed to fetch");
      const entries = server.past.get(bottleId) ?? [];
      return other instanceof Response ? other : Response.json({ version: 1, accountId: server.signedIn, view: "bottle", body: { bottle: ownBottle(bottleId), sameWine: 1, rows: entries.slice(from, to), next: to < entries.length ? String(to) : null } });
    }
    const isRead = init.method === undefined;
    if (isRead) server.reads = [...server.reads, url];
    else {
      server.sent = [...server.sent, JSON.parse(init.body as string) as MarketRequest];
      // Long enough for the screen to show that it is on its way.
      await turns(2);
    }
    const other = await (isRead ? server.nextRead : server.next).shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other instanceof Response) return other;
    const port = world.reader(server.signedIn);
    if (isRead) {
      const query = Object.fromEntries(new URL(url, "http://test").searchParams) as MarketQuery;
      return answered(await port.read(query), (body) => ({ version: 1, accountId: server.signedIn, view: query.view, body }));
    }
    const answer = await port.run(server.sent.at(-1)!);
    if (other === "saved but lost") throw new TypeError("Failed to fetch");
    return answered(answer);
  }));
  return server;
}

export type Server = Awaited<ReturnType<typeof pretendMarket>>;

/** Does something as one person, past the screen. */
export async function run<K extends MarketCommand["kind"]>(world: MarketWorld, accountId: string, command: Extract<Short, { kind: K }>) {
  const answer = await world.reader(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command: await asOnPage(world, accountId, command) });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value as Extract<MarketResult, { kind: K }>;
}

type Listed = { server: Server; listingId: string };
/** Bea's question about a listing of Sam's, with her offer in it. */
export async function askAndOffer({ server: { world }, listingId }: Listed) {
  const { enquiryId } = await run(world, bea, { kind: "enquire", listingId, words: "Is it still there?" });
  return run(world, bea, { kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor: "15000", currency: "EUR" }, terms: MARKET_TERMS.version });
}
/** The same, and Sam's yes to it. */
export const agree = async (listed: Listed) => run(listed.server.world, sam, { kind: "accept_offer", offerId: (await askAndOffer(listed)).offerId, terms: MARKET_TERMS.version });

/** Lets everything that is on its way arrive. */
export async function settle() {
  for (let turn = 0; turn < 8; turn += 1) await act(() => turns(1));
}

/** An answer, or a read, that comes when the test lets it. */
export function later<T = null>() {
  let come = (_: T) => {};
  const answer = new Promise<T>((done) => { come = done; });
  return { answer, come: async (value: T) => { await act(async () => { come(value); }); await settle(); } };
}
export const refusal = (code: string, status = 409) => Response.json({ code }, { status });

/** Comes back to the tab: who is signed in is asked again, and then everything is read again. */
export async function back() {
  await act(async () => { requestPilotVisibilityCheck(); });
  await settle();
}
/** Goes to another tab, and gives the way back. */
export function leave() {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  return async () => {
    visibility.mockReturnValue("visible");
    await back();
  };
}
/** Cuts the connection, and gives what brings it back. */
export function cutOff() {
  const answers = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
  return () => { vi.stubGlobal("fetch", answers); };
}
/** Holds the question who is signed in, and gives what answers it. */
export function holdAccount() {
  const answers = globalThis.fetch, account = later<Response>();
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => (url === "/api/pilot/account" ? account.answer : answers(url, init))));
  return async (accountId: string) => { vi.stubGlobal("fetch", answers); await account.come(Response.json({ accountId, email: null })); };
}
/** What has the focus, if a browser would let it have the focus. */
export function focused() {
  const active = document.activeElement;
  return active?.matches("[tabindex], a[href], button, input, select, textarea") ? active.textContent : null;
}

/** Shows a screen with everything that it reads. */
export async function show(element: ReactElement) {
  const page = await mount(element);
  await settle();
  return page;
}
/** Takes every screen away, and forgets who was signed in, as on another device. */
export async function elsewhere() {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
}
/** For every test file that shows a screen. As in a browser, nothing that is hidden takes the focus, and a button that is turned off loses it. React has nothing to warn about. */
export function onScreens() {
  let turnedOff: MutationObserver, warnings: MockInstance<typeof console.error>;
  beforeEach(() => {
    warnings = vi.spyOn(console, "error");
    turnedOff = new MutationObserver(() => {
      const active = document.activeElement;
      if (!active?.hasAttribute("disabled")) return;
      // Happy DOM lets go of nothing that is turned off.
      active.removeAttribute("disabled");
      (active as HTMLElement).blur();
      active.setAttribute("disabled", "");
    });
    turnedOff.observe(document, { subtree: true, attributes: true, attributeFilter: ["disabled"] });
    const { showModal, close } = HTMLDialogElement.prototype;
    modal.clear();
    vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { modal.add(this); showModal.call(this); });
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { modal.delete(this); close.call(this); });
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options) { if (!this.closest("[hidden]")) focus.call(this, options); });
  });
  afterEach(async () => {
    await elsewhere();
    turnedOff.disconnect();
    const warned = warnings.mock.calls.map(([words]) => String(words));
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(warned).toEqual([]);
  });
}

/** The button or the link with these words. */
export const named = (place: ParentNode, words: string) => [...place.querySelectorAll<HTMLElement>("button, a")].find(({ textContent }) => textContent === words)!;

export async function press(place: ParentNode, words: string) {
  const button = named(place, words);
  button.focus();
  await click(button);
  await settle();
}
/** The buttons and links that aren't hidden. */
export const ways = (page: Element) => [...page.querySelectorAll("button, a")].filter((way) => !way.closest("[hidden]")).map(({ textContent }) => textContent);
/** The sheets that block all that is beside them. A sheet that is put away with its page counts as open too, but blocks nothing. */
const modal = new Set<HTMLElement>();
export const dialog = () => (document.querySelector<HTMLElement>("[role=dialog]") ?? [...modal].find((sheet) => sheet.isConnected) ?? null)!;
export const alertOf = (place: ParentNode) => place.querySelector("[role=alert]")?.textContent;
export const buttons = (place: ParentNode) => [...place.querySelectorAll("button")].map(({ textContent }) => textContent);
/** The red buttons and links. A screen has one at most. */
export const primaries = (place: ParentNode) => [...place.querySelectorAll(".bg-primary")].map(({ textContent }) => textContent);
/** The part of the page with this title. */
export const section = (page: ParentNode, title: string) => [...page.querySelectorAll("section")].find((one) => one.querySelector("h2")?.textContent === title)!;

/** Types into the field with this name, or chooses in it. */
export async function type(place: ParentNode, name: string, value: string) {
  const field = place.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
  await act(async () => {
    // Past React's own record of the value, or it would see no change.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
