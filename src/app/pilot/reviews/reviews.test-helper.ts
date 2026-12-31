import { act } from "react";
import { vi } from "vitest";

import { FakeReviews } from "@/domains/pilot/reviews/fake";
import { REVIEWS_REFUSALS, reviewsQuerySchema, reviewsRequestSchema, type ReviewsAnswer, type ReviewsCommand, type ReviewsRequest } from "@/domains/pilot/reviews/port";

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Accounts: Ana reads and writes, Bo and the others have written. */
export const [ana, bo, wine, v2018, v2019] = [1, 2, 60, 70, 71].map(uuid);
export const memberOf = (account: string) => uuid(100 + Number(account.slice(-3)));

const refused = (code: keyof typeof REVIEWS_REFUSALS) => Response.json({ code, message: REVIEWS_REFUSALS[code].message }, { status: REVIEWS_REFUSALS[code].status });
const answered = (answer: ReviewsAnswer<unknown>, body: (value: unknown) => unknown = (value) => value) => (answer.ok ? Response.json(body(answer.value)) : refused(answer.refusal));

/**
 * The Reviews route, answered by the in-memory port for the person who is signed in; null is a visitor. `sent` holds every command
 * that arrived. `nextRead` and `nextSend` answer one request another way: "lost" carries a command out and loses its answer.
 */
export function pretendReviews(signedIn: string | null = ana) {
  let time = Date.parse("2026-12-26T12:00:00Z"), keys = 8000;
  const reviews = new FakeReviews(() => (time += 1000));
  for (let n = 1; n <= 8; n += 1) reviews.join({ accountId: uuid(n), memberId: uuid(100 + n), handle: `person_${n}`, displayName: `Person ${n}` });
  reviews.addWine(wine, "Example Estate", "Slope", { [v2018]: 2018, [v2019]: 2019 });
  const server = { reviews, signedIn, sent: [] as ReviewsRequest[], reads: [] as string[], nextRead: [] as (Response | "lost")[], nextSend: [] as (Response | "lost")[], write };
  async function write(account: string, command: ReviewsCommand) {
    const answer = await reviews.as(account).run({ version: 1, accountId: account, operationKey: uuid(++keys), command });
    if (!answer.ok) throw new Error(answer.refusal);
    return answer.value;
  }
  vi.stubGlobal("fetch", vi.fn(async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://test");
    if (url.pathname !== "/api/pilot/reviews") throw new Error(`Not a Reviews request: ${address}`);
    const port = reviews.as(server.signedIn);
    if (init.method === "POST") {
      const request = reviewsRequestSchema.parse(JSON.parse(String(init.body)));
      server.sent = [...server.sent, request];
      const other = server.nextSend.shift();
      if (other instanceof Response) return other;
      const answer = await port.run(request);
      if (other === "lost") throw new TypeError("Failed to fetch");
      return answered(answer);
    }
    server.reads = [...server.reads, url.search];
    const other = server.nextRead.shift();
    if (other === "lost") throw new TypeError("Failed to fetch");
    if (other) return other;
    const query = reviewsQuerySchema.parse(Object.fromEntries(url.searchParams));
    return answered(await port.read(query), (body) => ({ version: 1, accountId: server.signedIn, view: query.view, body }));
  }));
  return server;
}
export type Server = ReturnType<typeof pretendReviews>;
export const stars = (halfStars: number, more: Partial<Extract<ReviewsCommand, { kind: "write_review" }>> = {}): ReviewsCommand =>
  ({ kind: "write_review", wineId: wine, editionId: null, halfStars, text: null, audience: "everyone", ...more });
export const cost = (amountMinor: string, more: Partial<Extract<ReviewsCommand, { kind: "add_price" }>> = {}): ReviewsCommand =>
  ({ kind: "add_price", wineId: wine, editionId: null, price: { amountMinor, currency: "EUR" }, shop: "Example Cellars", seenOn: "2026-12-20", ...more });

/** Lets every request that is on its way be answered. */
export async function settle() {
  for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 1)); });
}
export const section = (page: Element, title: string) => [...page.querySelectorAll("section")].find((one) => one.querySelector("h2")?.textContent === title);
export const button = (page: Element, words: string) => [...page.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent) === words || one.textContent === words)!;
export async function press(page: Element, words: string) {
  const one = button(page, words);
  if (!one) throw new Error(`No button says "${words}".`);
  await act(async () => { one.focus(); one.click(); });
  await settle();
}
/** Types into, picks or moves the field with this label. */
export async function fill(page: Element, label: string, value: string) {
  const id = [...page.querySelectorAll("label")].find((one) => one.textContent?.startsWith(label))?.htmlFor;
  const field = page.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[id="${id}"]`);
  if (!field) throw new Error(`No field is called "${label}".`);
  await act(async () => {
    if (field instanceof HTMLInputElement && field.type === "radio") { field.click(); return; }
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
