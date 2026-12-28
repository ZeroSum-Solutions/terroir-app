// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import { alertOf, named, onScreens, press, sam, settle, uuid } from "./market-test-helpers";
import MarketPage from "./page";

const identity = { package_id: uuid(20), wine_id: uuid(21), producer_name: "Clos Exemple", wine_name: "Les Terrasses", vintage_kind: "year", vintage_year: 2019, volume_ml: 750, package_kind: "bottle", rights: "owner-created", release_id: uuid(22) };
const bottle = (n: number, status = "sealed") => ({ id: uuid(n), lotId: uuid(30), locationId: uuid(31), stateVersion: 0, status, remainingMl: 750, identity });
const collection = (bottles: unknown[], actorUserId = sam) => Response.json({ actorUserId, scope: { tenantId: uuid(40), actorId: uuid(41) }, tenantName: "Sam's cellar",
  bottles, identities: [identity], locations: [], photos: [] });

/** The page where a bottle is chosen, with one answer for each time the collection is read. */
async function choose(...answers: Response[]) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url === "/api/pilot/account" ? Response.json({ accountId: sam, email: null }) : url === "/api/pilot/collection" ? answers.shift()! : new Response(null, { status: 500 }))));
  const page = await mount(await MarketPage({ searchParams: Promise.resolve({ show: "choose" }) }));
  await settle();
  return page;
}
const links = (page: Element) => [...page.querySelectorAll("ul[aria-label='Your sealed bottles'] a")];

onScreens();

describe("choosing a bottle to list", () => {
  it("leads from each sealed bottle to its form, and tells bottles with the same name apart", async () => {
    const page = await choose(collection([bottle(5), bottle(6), bottle(7, "open")]));
    expect(page.querySelector("h1")?.textContent).toBe("List a bottle");
    expect(links(page).map((link) => link.getAttribute("href"))).toEqual([5, 6].map((n) => `/pilot/market?bottle=${uuid(n)}`));
    expect(links(page)[0].textContent).toContain("Clos Exemple, 2019, 750 ml");
    expect(links(page)[0].textContent).not.toBe(links(page)[1].textContent);
  });

  it("sends somebody without a sealed bottle to their collection", async () => {
    const page = await choose(collection([bottle(7, "open")]));
    expect(page.textContent).toContain("You have no sealed bottle in your collection.");
    expect(named(page, "Go to your collection")?.getAttribute("href")).toBe("/pilot/collection");
  });

  it("offers another try when it can't be read, and takes no other account's bottles", async () => {
    const page = await choose(collection([bottle(5)], uuid(2)), collection([bottle(5)]));
    expect(alertOf(page)).toContain("We couldn’t load your bottles.");
    expect(links(page)).toEqual([]);
    await press(page, "Try again");
    expect(links(page)).toHaveLength(1);
  });

  it("says so when the account has no collection", async () => {
    const page = await choose(Response.json({ message: "No." }, { status: 403 }));
    expect(alertOf(page)).toContain("This account has no collection of its own");
    expect(named(page, "Try again")).toBeUndefined();
  });
});
