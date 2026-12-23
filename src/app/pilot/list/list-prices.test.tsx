import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACCOUNT, id, priceAnswer, scope, series } from "./list-page.test-helper";
import { ListPrices } from "./list-prices";

let root: Root, container: HTMLDivElement;
let requests: { url: string; answer: (body: unknown, status?: number) => Promise<void> }[];
beforeEach(() => {
  requests = [];
  vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>((resolve) => {
    requests.push({ url, answer: (body, status = 200) => act(async () => { resolve(Response.json(body, { status })); }) });
  })));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => act(async () => root.unmount()));
const show = (n: number, actorUserId = ACCOUNT) => act(async () => root.render(<ListPrices actorUserId={actorUserId} scope={{ tenantId: scope.businessId, venueId: scope.venueId }} packageId={id(100 + n)} />));
const last = () => requests[requests.length - 1];
const session = (detail?: object) => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail })); });
const text = () => container.textContent;

it("shows every price in effect with its tax wording, and says when there is none", async () => {
  await show(1);
  expect(last().url).toBe(`/api/pilot/list/prices?businessId=${id(1)}&venueId=${id(2)}&packageIds=${id(101)}`);
  await last().answer(priceAnswer([series(1, "1200", id(302), { serving: "glass", pourMl: 150 }), series(1, "4800", id(301))]));
  expect(text()).toBe("List price now: Bottle USD 48.00 before tax; Glass 150 ml USD 12.00 before tax");
  await show(2);
  expect(text()).toBe("Reading the list price…");
  await last().answer(priceAnswer([]));
  expect(text()).toBe("List price now: No price yet");
});

it("never shows one wine's late answer under another wine", async () => {
  await show(1);
  const first = last();
  await show(2);
  await first.answer(priceAnswer([series(1, "4800")]));
  expect(text()).toBe("Reading the list price…");
});

it("refuses another person's or venue's answer, and does not call a failed read a missing price", async () => {
  await show(1);
  await last().answer({ ...priceAnswer([series(1, "4800")]), accountId: id(91) });
  expect(text()).toBe("This account can’t see the list price here.");
  await show(2);
  await last().answer({ ...priceAnswer([series(2, "4800")]), venueId: id(9) });
  expect(text()).toBe("This account can’t see the list price here.");
  await show(3);
  await last().answer({ message: "down" }, 503);
  expect(text()).toContain("The list price couldn’t be read.");
  await act(async () => container.querySelector("button")!.click());
  await last().answer(priceAnswer([series(3, "900")]));
  expect(text()).toContain("USD 9.00");
});

it("reads again on a return to the tab, and clears at once when the session changes or access ended", async () => {
  await show(1);
  await last().answer(priceAnswer([series(1, "4800")]));
  await session({ reason: "visibility" });
  expect(requests).toHaveLength(2);
  expect(text()).toBe("Reading the list price…");
  await last().answer({ message: "no" }, 403);
  expect(text()).not.toContain("USD");
  await show(2);
  await last().answer(priceAnswer([series(2, "4800")]));
  await session();
  expect(text()).toBe("Reading the list price…");
});

it("reads again every minute, and stops saying now when that fails", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const minute = () => act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    await show(1);
    await last().answer(priceAnswer([series(1, "4800")]));
    await minute();
    expect(requests).toHaveLength(2);
    expect(text()).toContain("List price now: Bottle USD 48.00");
    await last().answer(priceAnswer([series(1, "5100", id(302))]));
    expect(text()).toContain("List price now: Bottle USD 51.00");
    await minute();
    await last().answer({ message: "down" }, 503);
    expect(text()).not.toContain("now");
    expect(text()).toContain("List price when last read: Bottle USD 51.00");
    await minute();
    await last().answer({ message: "no" }, 403);
    expect(text()).toBe("This account can’t see the list price here.");
  } finally { vi.useRealTimers(); }
});

it("keeps the newest price when the first question about the same wine is answered last", async () => {
  await show(1);
  const first = last();
  await show(2);
  await show(1);
  await last().answer(priceAnswer([series(1, "4800", id(302))]));
  expect(text()).toContain("List price now: Bottle USD 48.00");
  await first.answer(priceAnswer([series(1, "4000")]));
  expect(text()).toContain("List price now: Bottle USD 48.00");
});

it("asks no more after a refusal", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await show(1);
    await last().answer({ message: "no" }, 403);
    await act(async () => { await vi.advanceTimersByTimeAsync(125_000); });
    expect(requests).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});
