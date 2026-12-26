// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { mount } from "@/test/render";

import { bea, onScreens, pretendMarket, settle, uuid } from "./market-test-helpers";
import MarketPage from "./page";

onScreens();

describe("Market's page", () => {
  it.each([
    ["everything", {}, "Market", "All", ["view=browse"]],
    ["one wine", { wine: uuid(701) }, "Market", undefined, [`view=browse&wineId=${uuid(701)}`]],
    ["one seller", { seller: uuid(9) }, "Market", undefined, [`view=browse&sellerId=${uuid(9)}`]],
    ["one's own", { show: "mine" }, "Market", "Your listings", ["view=mine"]],
    ["what one asked", { show: "asked" }, "Market", "Your questions", ["view=enquiries&side=buying"]],
    ["the form for a bottle", { bottle: uuid(5) }, "List a bottle", undefined, [`view=bottle&id=${uuid(5)}`]],
    ["everything, when it doesn't know what is asked", { show: "sold", wine: ["a", "b"] }, "Market", "All", ["view=browse"]],
  ] as const)("shows %s", async (_, asked, title, tab, reads) => {
    const server = await pretendMarket(bea);
    const page = await mount(await MarketPage({ searchParams: Promise.resolve(asked as never) }));
    await settle();
    expect(page.querySelector("h1")?.textContent).toBe(title);
    expect(page.querySelector("[aria-current=page]")?.textContent).toBe(tab);
    expect(server.reads).toEqual(reads.map((query) => `/api/pilot/market?${query}`));
  });
});
