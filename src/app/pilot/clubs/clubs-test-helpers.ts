import { act, useMemo, useSyncExternalStore } from "react";
import { afterEach, beforeEach, vi } from "vitest";

import type { FakeMember } from "@/domains/pilot/clubs/fake-base";
import { FakeTastings } from "@/domains/pilot/clubs/fake-events";
import { CLUBS_REFUSALS, EVENTS_REFUSALS, type ClubAccess, type ClubsCommand, type ClubsQuery, type ClubsRequest, type EventsCommand, type EventsQuery, type EventsRequest, type EventsResult } from "@/domains/pilot/clubs/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup } from "@/test/render";

import type { View } from "./clubs-api";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Accounts, and the public member id of each. */
export const [ana, bo, cy] = [uuid(1), uuid(2), uuid(3)];
export const member = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));

type Next = Response | "lost" | "saved but lost";
const REFUSALS = { ...EVENTS_REFUSALS, ...CLUBS_REFUSALS };
type Code = keyof typeof REFUSALS;

/**
 * The account and Clubs routes and the search for people, answered by the in-memory port for the person who is signed in; null is a visitor. `next`
 * answers one command another way, and `nextRead` one read.
 */
export function pretendClubs(signedIn: string | null = bo) {
  let ids = 9000;
  const time = { now: Date.parse("2026-12-26T12:00:00Z") };
  const clubs = new FakeTastings(() => time.now, () => uuid(++ids));
  for (const [accountId, name] of [[ana, "Ana"], [bo, "Bo"], [cy, "Cy"]]) clubs.join({ accountId, memberId: member(accountId), handle: `${name.toLowerCase()}_test`, displayName: name });
  const server = { clubs, time, signedIn, /** Their tables come after those of clubs. */ hasTastings: false, sent: [] as (ClubsRequest | EventsRequest)[], next: [] as Next[], reads: [] as string[], searches: [] as string[], nextRead: [] as Response[] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === "/api/pilot/account") return server.signedIn === null ? new Response(null, { status: 401 }) : Response.json({ accountId: server.signedIn, email: null });
    if (url.startsWith("/api/pilot/people?")) {
      const typed = new URL(url, "http://test").searchParams.get("handle")!;
      server.searches = [...server.searches, typed];
      // The start of a handle finds only open profiles, and nobody's profile is one until they choose so.
      const isFound = ({ handle, audience, closed }: FakeMember) => !closed && audience !== "only_me" && (handle === typed || (audience !== "followers" && handle.startsWith(typed)));
      const people = [...clubs.members.values()].filter(isFound).slice(0, 20).map(({ memberId, handle, displayName }) => ({ state: "member", memberId, handle, displayName }));
      return server.nextRead.shift() ?? Response.json({ version: 1, view: "find", people });
    }
    const answered = (answer: { ok: true; value: unknown } | { ok: false; refusal: Code }, body: (value: unknown) => unknown) =>
      (answer.ok ? Response.json(body(answer.value)) : Response.json({ code: answer.refusal, message: "From the server." }, { status: REFUSALS[answer.refusal].status }));
    const isTasting = url.startsWith("/api/pilot/clubs/events");
    if (isTasting && !server.hasTastings) return Response.json({ code: "not_ready", message: "x" }, { status: 503 });
    if (init.method === undefined) {
      const query = Object.fromEntries(new URL(url, "http://test").searchParams) as unknown as ClubsQuery | EventsQuery;
      server.reads = [...server.reads, query.view];
      return server.nextRead.shift() ?? answered(await (isTasting ? clubs.tastingsAs(server.signedIn).read(query as EventsQuery) : clubs.as(server.signedIn).read(query as ClubsQuery)), (body) => ({ version: 1, accountId: server.signedIn, view: query.view, body }));
    }
    const request = JSON.parse(init.body as string) as ClubsRequest | EventsRequest;
    server.sent = [...server.sent, request];
    const other = server.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other instanceof Response) return other;
    const answer = await (isTasting ? clubs.tastingsAs(server.signedIn).run(request as EventsRequest) : clubs.as(server.signedIn).run(request as ClubsRequest));
    if (other === "saved but lost") throw new TypeError("Failed to fetch");
    return answered(answer, (value) => value);
  }));
  /** Sends commands as one person, past the screen, and answers with the club of the last one. */
  const run = async (accountId: string, ...commands: ClubsCommand[]) => {
    let clubId = "";
    for (const command of commands) {
      const answer = await clubs.as(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
      if (!answer.ok) throw new Error(answer.refusal);
      ({ clubId } = answer.value);
    }
    return clubId;
  };
  /** The same for tastings, and answers with the last answer. */
  const plan = async (accountId: string, ...commands: EventsCommand[]) => {
    let last: EventsResult | null = null;
    for (const command of commands) {
      const answer = await clubs.tastingsAs(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
      if (!answer.ok) throw new Error(answer.refusal);
      last = answer.value;
    }
    return last as EventsResult & { eventId: string };
  };
  const start = (access: ClubAccess, name = "Tuesday Tasters", area: string | null = "Porto") => run(ana, { kind: "start_club", name, about: "One region a month.\n\nBring a glass.", area, access });
  return Object.assign(server, { run, plan, start });
}

/** A pretend server for every test of a file, and nothing of one test left for the next. */
export function eachTest(signedIn: string | null = bo) {
  const here = {} as { server: ReturnType<typeof pretendClubs> };
  beforeEach(() => { here.server = pretendClubs(signedIn); });
  afterEach(async () => {
    await cleanup();
    // The page remembers whose it was.
    window.dispatchEvent(new Event("terroir:session-changed"));
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    router.replace.mockReset();
    router.push.mockReset();
    goTo("/");
  });
  return here;
}

const ADDRESS = "test:address", changeAddress = window.history.replaceState;
const hears = (draw: () => void) => { window.addEventListener(ADDRESS, draw); return () => window.removeEventListener(ADDRESS, draw); };
/** Changes the address, and the page hears of it as it does with the real router. */
export function goTo(path: string) { changeAddress.call(window.history, null, "", path); window.dispatchEvent(new Event(ADDRESS)); }
window.history.replaceState = (_state, _title, path) => goTo(String(path));
export const router = { replace: vi.fn(), push: vi.fn() };
/** For `vi.mock("next/navigation", …)`. */
export const navigation = {
  useRouter: () => router,
  useSearchParams: function useSearchParams() {
    const search = useSyncExternalStore(hears, () => window.location.search);
    return useMemo(() => new URLSearchParams(search), [search]);
  },
};

/** Keeps the answers to some requests back until the function that it returns is called, and a lost one too. They come even after the page stopped waiting. */
export function holdBack(isOne: (url: string, init: RequestInit) => boolean, times = Infinity) {
  const real = fetch as unknown as (url: string, init: RequestInit) => Promise<Response>;
  let release!: () => void, left = times;
  const gate = new Promise<void>((done) => { release = done; });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (left === 0 || !isOne(url, init)) return real(url, init);
    left -= 1;
    const answer = real(url, init);
    await Promise.allSettled([answer]);
    await gate;
    return answer;
  });
  return async () => { await act(async () => release()); await settle(); };
}
export const isCommand = (_url: string, init: RequestInit) => init.method === "POST";
export const isRead = (view: View) => (url: string) => url.includes(`view=${view}`);
/** The account route has no answer until the function that this returns is called. */
export function loseAccount() {
  const real = fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { if (url === "/api/pilot/account") throw new TypeError("Failed to fetch"); return real(url, init); });
  return () => vi.stubGlobal("fetch", real);
}
/** What a server that is down says. */
export const noAnswer = () => new Response("<html>", { status: 502 });
export const refusal = (code: Code) => Response.json({ code, message: "From the server." }, { status: REFUSALS[code].status });

/** A clock that stands still, so that a tap can come as soon after the last change as a test wants. */
export function stopClock() {
  let now = 10_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  /** A finger on a button, some time after the last change. A press from the keyboard is never the second half of a double tap. */
  return async function tapAfter(ms: number, one: Element) {
    now += ms;
    await act(async () => { one.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
    await settle();
  };
}
/** So many people join a club, one after another. */
export async function crowd(server: ReturnType<typeof pretendClubs>, clubId: string, count: number) {
  for (let n = 10; n < 10 + count; n += 1) {
    server.clubs.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `guest_${n}`, displayName: `G${n}` });
    server.time.now += 1000;
    await server.run(uuid(n), { kind: "join_club", clubId });
  }
}

/** Somebody comes back to the tab. */
export async function comeBack() { await act(async () => requestPilotVisibilityCheck()); await settle(); }
/** Somebody else signs in, here or in another tab. */
export async function signIn(server: { signedIn: string | null }, accountId: string | null) {
  server.signedIn = accountId;
  await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
  await settle();
}

/** Lets every read that is on its way arrive. */
export async function settle() {
  for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}
export const button = (words: string) => [...document.querySelectorAll("button")].find((one) => one.textContent === words)!;
export const buttons = () => [...document.querySelectorAll("button")].map((one) => one.textContent);
export const link = (words: string) => [...document.querySelectorAll("a")].find((one) => one.textContent?.startsWith(words)) ?? null;
export const said = () => [...document.querySelectorAll('[role="status"]')].map((one) => one.textContent).filter(Boolean).join("|");
export const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;
export const section = (title: string) => [...document.querySelectorAll("section")].find((one) => one.querySelector("h2")?.textContent === title);
/** The words where the keyboard is. */
export const focused = () => (document.activeElement === document.body ? null : document.activeElement?.textContent);
/** A press from the keyboard, so the button has the focus. */
export async function pressOn(one: HTMLElement | null | undefined) {
  if (!one) throw new Error(`Nothing to press among ${buttons().join(", ")}`);
  await act(async () => { one.focus(); one.click(); });
  await settle();
}
export async function press(words: string) {
  if (!button(words)) throw new Error(`No button "${words}" among ${buttons().join(", ")}`);
  await pressOn(button(words));
}
