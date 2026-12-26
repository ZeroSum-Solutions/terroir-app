import { act } from "react";
import { vi } from "vitest";

import { createFakeBottles, type FakeAccount, type NewBottles } from "@/domains/pilot/bottles/fake";
import { BOTTLES_REFUSALS, type BottleCommand, type BottleRequest, type BottlesAnswer, type BottlesQuery, type Claim, type HistoryEntry } from "@/domains/pilot/bottles/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click } from "@/test/render";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Two accounts. The actor of each has the number 100 more. */
export const [ana, bo] = [uuid(1), uuid(2)];
export const actorOf = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
export const HOME = { locationId: uuid(20), path: ["Home"] };
export const CELLAR = { locationId: uuid(21), path: ["Home", "Basement"] };
export const RACK = { unitId: uuid(22), unitName: "Hall rack", slotName: "Row 2, column 4" };
export const TINTO: NewBottles = { wine: { producerName: "Casa Verde", wineName: "Tinto", vintageKind: "year", vintageYear: 2016 }, place: HOME };

export const GIFT: Claim = { kind: "gift", when: "2019-05", words: "From a cousin", source: "memory", confidence: "sure" };
/** Fills the form with something that can be saved. */
export const VALID = { kind: "bought", year: "2019", month: "05", source: "paper", confidence: "likely" };

/** Another answer than the real one, once: one that never comes, a given one, or the real one only when the promise is done. */
type Other = Response | "lost" | Promise<Response | null> | null;
/**
 * The account and Bottles routes, answered by the in-memory port for the person who is signed in; null is nobody. `nextAccount`,
 * `next` and `nextSent` answer the next reads of the account, reads and commands another way.
 */
export function pretendBottles(signedIn: string | null = ana) {
  const clock = { time: Date.UTC(2025, 4, 1, 12) };
  const accounts: FakeAccount[] = [ana, bo].map((accountId) => ({ accountId, actorId: actorOf(accountId) }));
  const bottles = createFakeBottles({ accounts, now: () => clock.time });
  const server = { bottles, accounts, clock, signedIn, nextAccount: [] as Other[], reads: [] as string[], next: [] as Other[], sent: [] as BottleRequest[], nextSent: [] as (Other | "saved but lost")[], run };
  /** Does something as one person, a day later. */
  async function run(accountId: string, command: BottleCommand) {
    clock.time += 86_400_000;
    const answer = await bottles.as(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
    if (!answer.ok) throw new Error(answer.refusal);
    return answer.value;
  }
  const refused = (answer: Extract<BottlesAnswer<never>, { ok: false }>) =>
    Response.json({ code: answer.refusal, message: "From the server." }, { status: BOTTLES_REFUSALS[answer.refusal].status });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url === "/api/pilot/account") {
      const other = await server.nextAccount.shift();
      if (other === "lost") throw new TypeError("Failed to fetch");
      if (other) return other;
      return server.signedIn === null ? new Response(null, { status: 401 }) : Response.json({ accountId: server.signedIn, email: null });
    }
    if (init.method === "POST") {
      const request = JSON.parse(init.body as string) as BottleRequest;
      server.sent = [...server.sent, request];
      const other = await server.nextSent.shift();
      if (other === "lost") throw new TypeError("Failed to fetch");
      if (other && other !== "saved but lost") return other;
      const answer = await bottles.as(server.signedIn).run(request);
      if (other === "saved but lost") throw new TypeError("Failed to fetch");
      return answer.ok ? Response.json(answer.value) : refused(answer);
    }
    server.reads = [...server.reads, url];
    const other = await server.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other) return other;
    const query = Object.fromEntries(new URL(url, "http://test").searchParams) as BottlesQuery;
    const answer = await bottles.as(server.signedIn).read(query);
    return answer.ok ? Response.json({ version: 1, accountId: server.signedIn, view: query.view, body: answer.value })
      : refused(answer);
  }));
  return server;
}

/** Lets every read that is on its way arrive. */
export async function settle() {
  for (let turn = 0; turn < 4; turn += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}

/** Something that waits until `go`: `server.next = [answer.wait]`. */
export function later() {
  let go = () => {};
  const wait = new Promise<null>((done) => { go = () => done(null); });
  return { wait, go: async () => { go(); await settle(); } };
}
export const fails = (code: string, status: number) => Response.json({ code, message: "From the server." }, { status });
/** The page remembers whose it was, so the next test starts without that. */
export async function leave() {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}
/** Opens the bottle and pours from it, so its history has `count` lines after the one that says it was added. */
export async function drink(server: ReturnType<typeof pretendBottles>, bottleId: string, count: number) {
  await server.run(ana, { kind: "open", bottleId, expectedVersion: 0, preservation: "none" });
  for (let poured = 0; poured < count - 1; poured += 1) await server.run(ana, { kind: "pour", bottleId, expectedVersion: poured + 1, remainingMl: 750 - poured, amountMl: 1 });
}
export async function rowsOf<K extends HistoryEntry["kind"]>(server: ReturnType<typeof pretendBottles>, id: string, kind: K) {
  const answer = await server.bottles.as(ana).read({ view: "bottle", id });
  return answer.ok ? answer.value.rows.filter((entry): entry is Extract<HistoryEntry, { kind: K }> => entry.kind === kind) : [];
}

export const text = () => document.body.textContent ?? "";
export const lines = () => [...document.querySelectorAll<HTMLElement>("ol > li")];
export const button = (words: string) => [...document.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent ?? "").startsWith(words));
export const press = async (words: string) => { await click(button(words)!); await settle(); };
export const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((one) => one.textContent);
export const status = () => [...document.querySelectorAll('[role="status"]')].map((one) => one.textContent).filter(Boolean).join();
export const dialog = () => document.querySelector('[role="dialog"]')?.textContent ?? null;
export const field = (name: string) => document.querySelector<HTMLInputElement>(`form [name="${name}"]`)!;
export async function fill(values: Record<string, string>) {
  await act(async () => {
    for (const [name, value] of Object.entries(values)) {
      const target = field(name);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")!.set!.call(target, value);
      target.dispatchEvent(new Event(target.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    }
  });
}
/** A return to the tab. */
export const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
/** Presses a link the way a person does, and says whether the page kept them. */
export async function isKept(link: Element) {
  const pressed = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => { link.dispatchEvent(pressed); });
  return pressed.defaultPrevented;
}
