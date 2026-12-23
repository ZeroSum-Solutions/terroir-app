import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";
import { ListClient } from "./list-client";
import { forgetOtherAccounts } from "./pending";

/**
 * The wine list page in jsdom with a stand-in for its routes. The same request key answers the same way the database
 * would only if a test says so; every call is recorded with its body.
 */
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ACCOUNT = id(90);
export const scope = { businessId: id(1), venueId: id(2) };
export const wine = (n: number, name = "Village Rouge") => ({ packageId: id(100 + n), producer: "Domaine Test", wine: name, vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750 });
export const row = (n: number, name?: string, more = {}) => ({ ...wine(n, name), approvalId: id(200 + n), removedAt: null, replacedBy: null, replaces: null, ...more });
export const series = (n: number, amountMinor: string, priceId = id(300 + n), more = {}) => ({ packageId: id(100 + n), serving: "bottle", pourMl: null, newestPriceId: priceId, next: null,
  current: { priceId, amountMinor, currency: "USD", taxBasis: "before_tax", from: "2026-12-01T12:00:00.000Z" }, ...more });
export const priceAnswer = (prices: unknown[], more = {}) => ({ version: 1, accountId: ACCOUNT, ...scope, currency: "USD", timeZone: "Europe/Paris", canEdit: true, readAt: "2026-12-02T12:00:00.000Z", prices, ...more });
export const page = (wines: unknown[], prices: unknown[] = [], more: { list?: object; prices?: object; canSeeMargin?: boolean } = {}) => ({
  accountId: ACCOUNT, businessName: "Synthetic Bistro", venueName: "Dining room", canSeeMargin: more.canSeeMargin ?? false,
  list: { version: 1, ...scope, view: "listed", canEdit: true, total: wines.length, wines, nextCursor: null, ...more.list }, prices: { ...priceAnswer(prices, more.prices), accountId: undefined },
});

export type Call = { method: string; path: string; params: URLSearchParams; body?: Record<string, unknown> };
export type Answer = (call: Call) => unknown;
export const calls: Call[] = [];
/** "GET /path" to its answer. A test fills it in. */
export const site: { routes: Record<string, Answer> } = { routes: {} };
const roots: Root[] = [];
export const refuse = (status: number, code: string, message: string) => Response.json({ code, message }, { status });

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    const call = { method: init?.method ?? "GET", path: url.pathname, params: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const answer = await site.routes[`${call.method} ${call.path}`]?.(call);
    return answer instanceof Response ? answer : answer === undefined ? Response.json({ message: "missing" }, { status: 500 }) : Response.json(answer);
  }));
});
/** Leaves the page, as following a link does. */
export async function unmountAll() {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
}
afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  site.routes = {};
  forgetOtherAccounts("nobody");
});

export const settle = (ms = 0) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
export async function mount(initialScope: typeof scope | null = scope) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<ListClient initialScope={initialScope ?? undefined} />));
  await settle();
}
export const text = () => document.body.textContent ?? "";
export const button = (name: string) => [...document.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent)?.startsWith(name));
export async function press(name: string) {
  const found = button(name);
  if (!found) throw new Error(`no button ${name}`);
  await act(async () => found.click());
  await settle();
}
export const field = (label: string) => [...document.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))!.querySelector("input, select") as HTMLInputElement;
export async function type(label: string, value: string) {
  const input = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
export const posts = (path: string) => calls.filter((call) => call.method === "POST" && call.path === path).map((call) => call.body!);
export const LIST = "/api/pilot/list", PRICES = "/api/pilot/list/prices", MARGINS = "/api/pilot/list/margins";
export const reads = (path: string) => calls.filter((call) => call.method === "GET" && call.path === path);
/** An answer that comes when the test says so. */
export function later() {
  let give = (answer: unknown) => { void answer; };
  const answer = new Promise((resolve) => { give = resolve; });
  return { answer, give: async (value: unknown) => { give(value); await settle(); } };
}
/** The database's answer to a price save: one line for each line sent. `n` numbers the wine as in `row(n)`. */
export function savedLines(body: Record<string, unknown>, more = {}) {
  const lines = body.lines as { approvalId: string; serving: string; pourMl: number | null }[];
  return { version: 1, kind: "set_prices", accountId: ACCOUNT, ...scope, currency: "USD", replayed: false, ...more,
    lines: lines.map((line, index) => ({ packageId: id(Number(line.approvalId.slice(-12)) - 100), serving: line.serving, pourMl: line.pourMl, priceId: id(400 + index), outcome: "saved" })) };
}
export const marginAnswer = (more = {}, rowMore = {}) => ({ version: 1, accountId: ACCOUNT, ...scope, readAt: "2026-12-02T12:00:00.000Z", rows: [{ packageId: id(101), serving: "bottle", pourMl: null, priceId: id(301), priceMinor: "5000", currency: "USD",
  priceFrom: "2026-12-01T12:00:00.000Z", cost: { amountMinor: "1500", currency: "USD", receivedAt: "2026-11-20T12:00:00.000Z" }, margin: { state: "known", profitMinor: "3500", marginPercent: "70.0%", costPercent: "30.0%" }, ...rowMore }], ...more });
export const backToTab = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
