import { act, createElement, useState } from "react";
import { vi } from "vitest";

import { createFakeReviews, type FakeMember, type FakeReviewsOptions } from "@/domains/pilot/reviews/fake";
import { REVIEW_REFUSALS, reviewQuerySchema, type ReviewCommand, type ReviewRequest, type ReviewResult } from "@/domains/pilot/reviews/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { WINES_REFUSALS } from "@/domains/pilot/wines/port";
import { mount } from "@/test/render";

import { WinePanel } from "./wine-panel";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Accounts, and the public member id of each. `guest` has an account and hasn't joined. */
export const [ana, bo, cy, mod, guest] = [1, 2, 3, 4, 5].map(uuid);
export const member = (accountId: string) => uuid(100 + Number(accountId.slice(-3)));
export const [page, v2019, v2020] = [201, 202, 203].map(uuid);

const words: Record<string, { status: number; message: string }> = { ...SAFETY_REFUSALS, ...WINES_REFUSALS, ...REVIEW_REFUSALS };
/** `undefined`: the port answers after all. "lost" never arrived, and "saved but lost" was carried out. */
type Answer = Response | "lost" | "saved but lost" | undefined;

export const refused = (code: string, status = 403) => Response.json({ code, message: "From the server." }, { status });

/** The Reviews route, answered by the in-memory port for the person who is signed in; null is nobody. */
export function pretendReviews(signedIn: string | null = ana) {
  sessionStorage.clear();
  const names = ["ana_test", "bo_test", "cy_test", "mod_test"];
  const members: FakeMember[] = [ana, bo, cy, mod].map((accountId, i) => ({ accountId, memberId: member(accountId), handle: names[i], displayName: names[i], moderator: accountId === mod }));
  let time = Date.parse("2026-12-26T12:00:00Z");
  const vintages: Record<string, number> = { [v2019]: 2019, [v2020]: 2020 };
  const options: FakeReviewsOptions = {
    members, now: () => (time += 1000),
    wine: ({ wineId, editionId }) => (wineId !== page || (editionId !== null && !(editionId in vintages)) ? null
      : { wineId, editionId, producer: "Clos Exemple", name: "Les Terrasses", vintage: editionId === null ? null : vintages[editionId], style: "red" }),
  };
  const reviews = createFakeReviews(options);
  const server = { reviews, options, members, signedIn, sent: [] as ReviewRequest[], next: [] as (Answer | Promise<Answer>)[], reads: [] as string[], nextRead: [] as (Response | undefined | Promise<Response | undefined>)[] };
  const answered = <T>(answer: { ok: true; value: T } | { ok: false; refusal: string }) => (answer.ok ? Response.json(answer.value)
    : Response.json({ code: answer.refusal, message: words[answer.refusal].message }, { status: words[answer.refusal].status }));
  vi.stubGlobal("fetch", vi.fn(async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://local.test");
    if (url.pathname !== "/api/pilot/reviews") throw new Error(`Not a Reviews request: ${address}`);
    if (init.method === undefined) {
      const query = reviewQuerySchema.parse(Object.fromEntries(url.searchParams));
      server.reads = [...server.reads, query.view];
      return await server.nextRead.shift() ?? answered(await reviews.as(server.signedIn).read(query));
    }
    const request = JSON.parse(String(init.body)) as ReviewRequest;
    server.sent = [...server.sent, request];
    const other = await server.next.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other instanceof Response) return other;
    const answer = await reviews.as(server.signedIn).run(request);
    if (other === "saved but lost") throw new TypeError("Failed to fetch");
    return answered(answer);
  }));
  return server;
}
export type Server = ReturnType<typeof pretendReviews>;

/** Keeps the answer to the next command back until the test lets it go. */
export function hold(server: Server) {
  let letGo!: (answer: Answer) => void;
  server.next = [new Promise<Answer>((done) => { letGo = done; })];
  return async (answer?: Answer) => { letGo(answer); await settle(); };
}

type Save = Extract<ReviewCommand, { kind: "save" }>;
/** Sends one command as one person, past the screen. */
export async function run<C extends ReviewCommand>({ reviews }: Server, accountId: string, command: C): Promise<Extract<ReviewResult, { kind: C["kind"] }>> {
  const answer = await reviews.as(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value as Extract<ReviewResult, { kind: C["kind"] }>;
}
export const save = (server: Server, accountId: string, change: Partial<Save> = {}) =>
  run(server, accountId, { kind: "save", wineId: page, editionId: v2019, base: null, halfStars: 8, note: "Dark fruit.", audience: "everyone", ...change });

/** Opens the panel as this person, or as a visitor. `show` then chooses another vintage on the page. */
export async function openPanel(server: Server, accountId: string | null = ana, editionId: string | null = v2019) {
  server.signedIn = accountId;
  let choose: (next: string | null) => void;
  function Page() {
    const [shown, setShown] = useState(editionId);
    choose = setShown;
    return createElement(WinePanel, { wineId: page, editionId: shown, accountId });
  }
  const container = await mount(createElement(Page));
  await settle();
  return { container, show: async (next: string | null) => { await act(async () => choose(next)); await settle(); } };
}
export const rows = () => [...document.querySelectorAll("li")].map((row) => row.textContent ?? "");
export const text = () => document.body.textContent ?? "";
export const statusText = () => document.querySelector('[role="status"]')?.textContent ?? null;
/** Fills in the whole form. */
export async function fill(stars = "4.5", audience = "Members", note = "Dark fruit.") {
  await press(choice(stars));
  await press(choice(audience));
  await type(note);
}

/** The button whose words start like this. */
export function button(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((one) => (one.textContent ?? "").startsWith(name));
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}
export const hasButton = (name: string) => [...document.querySelectorAll("button")].some((one) => (one.textContent ?? "").startsWith(name));
export const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;
/** The choice whose label starts with these words. */
export function choice(name: string): HTMLInputElement {
  const found = [...document.querySelectorAll("label")].find((one) => (one.textContent ?? "").startsWith(name));
  if (!found) throw new Error(`No choice "${name}"`);
  return found.querySelector("input")!;
}
export const chosen = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((one) => one.checked).map((one) => one.closest("label")!.textContent);
export const noteField = () => document.querySelector("textarea")!;

export async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(noteField(), text);
    noteField().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/** Lets every read that is on its way arrive. */
export async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((done) => setTimeout(done)); });
}
export const press = async (target: HTMLElement) => { await act(async () => target.click()); await settle(); };
export const submit = async () => { await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle(); };
