import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PurchasingClient } from "./purchasing-client";
import { BUSINESS, figures, id, point, row, USER, VENUE } from "./purchasing.fixtures.test-helper";

let root: Root, container: HTMLDivElement;
let requests: { url: string; answer: (status: number, body: unknown) => Promise<void> }[];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  requests = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>((resolve) => {
    requests.push({ url, answer: (status, body) => act(async () => { resolve(Response.json(body, { status })); }) });
  })));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const last = () => requests[requests.length - 1];
const marginReads = () => requests.filter((item) => item.url.startsWith("/api/pilot/list/margins"));
const cost = { state: "no_comparison", latest: point("1650", 1) } as const;
const priced = (n: number, more = {}) => ({ packageId: id(200 + n), serving: "bottle", pourMl: null, priceId: id(700 + n), priceMinor: "5000", currency: "USD", priceFrom: "2026-11-20T12:00:00.000Z",
  cost: { amountMinor: "1650", currency: "USD", receivedAt: "2026-11-21T12:00:00.000Z" }, margin: { state: "known", profitMinor: "3350", marginPercent: "67.0%", costPercent: "33.0%" }, ...more });
const margins = (rows: unknown[], accountId = USER) => ({ version: 1, accountId, businessId: BUSINESS, venueId: VENUE, readAt: "2026-12-01T12:00:00.000Z", rows });
async function openFirst(rows = [row(1, { cost })]) {
  await act(async () => root.render(<PurchasingClient initialScope={{ businessId: BUSINESS, venueId: VENUE }} />));
  await last().answer(200, figures(rows));
  await act(async () => [...container.querySelectorAll("button")].find((item) => item.textContent?.startsWith("Show details"))!.click());
}
const text = () => container.textContent ?? "";

it("asks for no margin when the figures came without cost", async () => {
  await openFirst([row(1)]);
  expect(marginReads()).toHaveLength(0);
  expect(text()).not.toMatch(/margin|cost|price/i);
});

it("shows each margin beside its own price and says what it assumes", async () => {
  await openFirst();
  expect(last().url).toBe(`/api/pilot/list/margins?businessId=${BUSINESS}&venueId=${VENUE}&packageIds=${id(201)}`);
  await last().answer(200, margins([priced(1), priced(1, { serving: "glass", pourMl: 150, priceId: id(790), priceMinor: "1200", margin: { state: "unavailable", reason: "tax_included" } })]));
  const [bottle, glass] = [...container.querySelectorAll("h4 + ul li")].map((item) => item.textContent);
  expect(bottle).toMatch(/^Bottle USD 50\.00, since .+\. Margin USD 33\.50, 67\.0% of the price\. The wine costs 33\.0% of the price, at USD 16\.50 per package\.$/);
  expect(glass).toMatch(/^Glass 150 ml USD 12\.00, since .+\. The price includes tax, so the margin can't be worked out\.$/);
  expect(text()).toContain("Margins assume the recorded cost is before tax.");
});

it("says there is no price yet, and tells a failed read apart from it", async () => {
  await openFirst();
  await last().answer(503, { message: "Try again in a moment." });
  expect(text()).toContain("The margin couldn’t be shown. Try again in a moment.");
  await act(async () => [...container.querySelectorAll("button")].find((item) => item.textContent === "Read the margin again")!.click());
  await last().answer(200, margins([]));
  expect(text()).toContain("No price yet");
});

it.each([
  ["a refusal", (answer: typeof last) => answer().answer(403, { code: "LIST_COST_DENIED", message: "no" })],
  ["another account's answer", (answer: typeof last) => answer().answer(200, margins([priced(1)], id(9)))],
])("takes every cost off the screen after %s, without asking again", async (_name, refuse) => {
  await openFirst([row(1, { cost }), row(2, { cost })]);
  expect(text()).toContain("USD 16.50");
  await refuse(last);
  expect(text()).toContain("Your access changed, so costs and margins are no longer shown.");
  expect(text()).not.toMatch(/USD|Latest cost/);
  expect(marginReads()).toHaveLength(1);
  await act(async () => [...container.querySelectorAll("button")].find((item) => item.textContent === "Refresh")!.click());
  await last().answer(200, figures([row(1), row(2)]));
  expect(text()).not.toContain("Your access changed");
});

it("hides costs and margins while access is checked again, and drops the late margin answer", async () => {
  await openFirst();
  const late = last();
  await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
  expect(text()).not.toMatch(/USD|margin/i);
  await late.answer(200, margins([priced(1)]));
  expect(text()).not.toMatch(/USD|margin/i);
});
