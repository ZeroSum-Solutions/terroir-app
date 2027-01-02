import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { cleanup, click, mount } from "@/test/render";
import { askedOf, findAddress, type Asked } from "./find-address";
import { FindClient } from "./find-client";
import WinesPage from "./page";
import { ADA, backToTab, button, entryRow, installWinesServer, later, row, server, sessionChanged, uuid, visible } from "./wines.test-helper";

vi.mock("next/link", () => ({ default: ({ children, scroll: _, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/image", () => ({ default: () => createElement("img", { alt: "" }) }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/pilot/wines", useSearchParams: () => new URLSearchParams() }));

installWinesServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); router.push.mockReset(); router.replace.mockReset(); });
const open = (asked: Asked = {}) => mount(<FindClient asked={asked} />);
const finds = () => server.reads.filter(({ view }) => view === "find");
const links = (page: Element) => [...page.querySelectorAll("a")].map((one) => [one.textContent, one.getAttribute("href")]);
const field = (page: Element, label: string) => {
  const id = [...page.querySelectorAll("label")].find((one) => one.textContent === label)!.htmlFor;
  return page.querySelector<HTMLInputElement | HTMLSelectElement>(`[id="${id}"]`)!;
};
const fill = (page: Element, label: string, value: string) => act(async () => {
  const input = field(page, label), kind = input instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(kind.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const submit = (page: Element) => act(async () => { page.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });

describe("finding a wine", () => {
  it("shows a visitor every wine there is, with where it comes from and a way to its page", async () => {
    server.rows = [row(1, { name: "Cuvée Modèle" }), row(2, { style: null, region: null, country: null, years: null })];
    const page = await open(), text = visible(page);
    expect(finds()).toEqual([{ view: "find" }]);
    for (const words of ["Every wine", "2 wines.", "Cuvée ModèleClos ExempleRed, Gard, FranceVintages 2018 to 2020", "Added by a member. Not checked yet."]) expect(text).toContain(words);
    expect(page.querySelector("li[tabindex] a")!.getAttribute("href")).toBe(`/pilot/wines?id=${uuid(1)}`);
    expect(links(page).at(-1)).toEqual(["Add a wine", "/pilot/wines?add=yes"]);
  });

  it("starts somebody without a name in mind from a meal or a style that has wines, and not once something was asked for", async () => {
    server.rows = [row(1)];
    const page = await open(), starts = links(page).filter(([, href]) => href === "/pilot/wines?style=red").map(([words]) => words);
    expect(starts).toEqual(["SteakRed wines", "PastaRed wines", "Hard cheeseRed wines", "Red"]);
    expect(visible(page)).not.toContain("White wines");
    const reds = await open({ style: "red" });
    expect(visible(reds)).toContain("Red wines1 wine.");
    expect(visible(reds)).not.toContain("What are you eating?");
    expect(reds.querySelector("details")!.open).toBe(false);
  });

  it("says what members rated and paid, and nothing for a wine without either", async () => {
    server.rows = [row(1), row(2), row(3)];
    server.totals = [
      { wineId: uuid(1), rating: { count: 12, average: 4.3 }, prices: [{ currency: "EUR", low: "1800", high: "2450", count: 6 }] },
      { wineId: uuid(2), rating: { count: 2, average: null }, prices: [] }, { wineId: uuid(3), rating: { count: 0, average: null }, prices: [] },
    ];
    const rows = [...(await open()).querySelectorAll("li[tabindex]")].map((one) => one.textContent);
    expect(rows[0]).toContain("4.3 of 5 stars12 ratings");
    expect(rows[0]).toMatch(/18\.00 to .*24\.50/);
    expect(rows[1]).toContain("2 ratings");
    expect(rows[1]).not.toContain("stars");
    expect(rows[2]).not.toContain("rating");
  });

  it("lists the wines of the catalog for words, after those of members, and says that it takes words", async () => {
    server.rows = [row(1)];
    server.entries = [entryRow(77, { producer: "Clos Exemple" })];
    expect(visible(await open())).toContain("Type a producer or a wine above to look through the whole catalog.");
    const page = await open({ text: "exemple" }), [mine, listed] = page.querySelectorAll("li[tabindex]");
    expect(visible(page)).not.toContain("Type a producer");
    expect(listed.textContent).toContain("Reserva 77Clos ExempleRed, Rioja, SpainVintages 2015 to 2016Every word matchesFrom X-Wines");
    expect(listed.querySelector("a")!.getAttribute("href")).toBe("/pilot/wines?entry=77");
    expect(mine.textContent).not.toContain("X-Wines");
    expect(visible(page)).toContain("X-Wines, CC0 1.0. From its source, not checked.");
  });

  it("says where wines come from once when it is the same for all, and else for each", async () => {
    const said = (text: string) => text.split("Not checked yet.").length - 1, [one, two] = [row(1), row(2)];
    server.rows = [one, two];
    expect(said(visible(await open()))).toBe(1);
    server.rows = [one, two, row(3, { origin: { ...one.origin, name: "Somebody else" } })];
    expect(said(visible(await open()))).toBe(3);
  });

  it("puts what is asked for in the address, where it can be shared", async () => {
    const page = await open();
    await fill(page, "Producer, wine or year", "  exemple ");
    await fill(page, "Country", "Italia");
    await fill(page, "Region", "Puglia");
    await fill(page, "From year", "2010");
    await submit(page);
    expect(router.push).toHaveBeenCalledWith("/pilot/wines?text=exemple&country=Italia&region=Puglia&fromYear=2010", { scroll: false });
    await fill(page, "Country", "France");
    expect(field(page, "Region").value).toBe("");
  });

  it("asks for what the address says, and says how well each wine fits", async () => {
    server.rows = [row(1), row(2, { producer: "Tenuta Prova" })];
    const page = await open({ text: "prova", country: "Italia", order: "oldest" });
    expect(finds()).toEqual([{ view: "find", text: "prova", country: "Italia", order: "oldest" }]);
    expect(visible(page)).toContain("What we found1 wine.");
    expect(visible(page)).toContain("Every word matches");
    expect([field(page, "Producer, wine or year").value, field(page, "Country").value, page.querySelector("details")!.open]).toEqual(["prova", "Italia", true]);
  });

  it("offers to add the wine when nothing is found, and keeps the words that were typed out of that address", async () => {
    const page = await open({ text: "clos nulle part" });
    expect(visible(page)).toContain("No wine found.");
    expect(links(page)).toEqual([["Add a wine", "/pilot/wines?add=yes"]]);
  });

  it("says which years it can take, and asks nothing", async () => {
    const page = await open();
    await fill(page, "From year", "2020");
    await fill(page, "To year", "2010");
    await submit(page);
    expect(page.querySelector("[role=alert]")!.textContent).toBe("Give years between 1800 and 2200, the earlier one first.");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("goes on from the last wine, moves the focus to the first new one, and tries again after no answer", async () => {
    server.rows = [1, 2, 3].map((n) => row(n));
    server.limit = 2;
    const page = await open();
    expect(visible(page)).toContain("2 wines, and there are more.");
    server.onRead = async () => { throw new TypeError("Failed to fetch"); };
    await click(button(page, "Show more"));
    expect(page.querySelectorAll("li[tabindex]")).toHaveLength(2);
    server.onRead = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(visible(page)).toContain("3 wines.");
    expect(document.activeElement).toBe(page.querySelectorAll("li[tabindex]")[2]);
    expect(button(page, "Show more")).toBeUndefined();
  });

  it("offers no other try for more wines when that would end the same, and the way to the age answer when that is missing", async () => {
    server.rows = [1, 2, 3].map((n) => row(n));
    server.limit = 2;
    for (const [code, ways] of [["SETUP_ACTOR_DISABLED", []], ["PEOPLE_AGE_NEEDED", ["Answer on Your profile"]]] as const) {
      server.onRead = async (reply) => reply();
      const page = await open();
      server.onRead = async () => Response.json({ code, message: "No." }, { status: 403 });
      await click(button(page, "Show more"));
      expect(page.querySelectorAll("li[tabindex]")).toHaveLength(2);
      expect(page.querySelector("[role=alert]")!.textContent).toBe("No.");
      expect([button(page, "Try again"), button(page, "Show more")]).toEqual([undefined, undefined]);
      expect(links(page).map(([words]) => words).filter((words) => words === "Answer on Your profile")).toEqual(ways);
      await cleanup();
    }
  });

  it("says a style and the usual order in words, also when no wine has that style", async () => {
    const page = await open(askedOf({ style: "fortified", order: "best" }));
    const style = field(page, "Style") as HTMLSelectElement;
    expect([style.value, style.selectedOptions[0].textContent, field(page, "Order").value]).toEqual(["fortified", "Fortified", ""]);
    expect(page.textContent).not.toContain("best");
  });

  it("keeps the parts that were opened over a return to the tab, and asks again after another sign-in", async () => {
    server.rows = [1, 2, 3].map((n) => row(n));
    server.limit = 2;
    const page = await open();
    await click(button(page, "Show more"));
    await backToTab();
    expect([page.querySelectorAll("li[tabindex]").length, finds().length]).toEqual([3, 2]);
    await sessionChanged();
    expect([page.querySelectorAll("li[tabindex]").length, finds().length]).toEqual([2, 3]);
  });

  it("shows only the answer to what was asked last", async () => {
    server.rows = [row(1), row(2, { producer: "Tenuta Prova" })];
    const slow = later();
    server.onRead = async (reply, query) => { if (query.view === "find") await slow.wait; return reply(); };
    const page = await open({ text: "exemple" });
    expect(visible(page)).toContain("Looking for wines…");
    await slow.release();
    expect(visible(page)).toContain("1 wine.");
  });

  it("asks a visitor for their age first, and shows any other refusal", async () => {
    server.onRead = async () => Response.json({ code: "PEOPLE_AGE_NEEDED", message: "Confirm your age." }, { status: 403 });
    window.history.replaceState(null, "", "/pilot/wines?text=prova");
    const page = await open({ text: "prova" });
    expect(router.replace.mock.calls.length + page.querySelectorAll("[role=alert]").length).toBeGreaterThan(0);
    await cleanup();
    server.onRead = async () => Response.json({ code: "SAFETY_NOT_OPEN", message: SAFETY_REFUSALS.SAFETY_NOT_OPEN.message }, { status: 403 });
    expect(visible(await open())).toContain(SAFETY_REFUSALS.SAFETY_NOT_OPEN.message);
  });

  it("still finds by words when what to browse by can't be read", async () => {
    server.rows = [row(1)];
    server.onRead = async (reply, query) => { if (query.view === "choices") throw new TypeError("Failed to fetch"); return reply(); };
    const page = await open({ country: "France" });
    expect(visible(page)).toContain("1 wine.");
    expect(field(page, "Country").value).toBe("France");
  });
});

describe("what to browse by", () => {
  const regions = (page: Element) => [...field(page, "Region").querySelectorAll("option")].map(({ value }) => value).filter(Boolean);
  const countries = (page: Element) => field(page, "Country").querySelectorAll("option").length;

  it("never offers the regions of the country before, also when the new ones can't be read", async () => {
    const page = await open({ country: "France" });
    expect(regions(page)).toEqual(["Gard"]);
    server.onRead = async (reply, query) => { if (query.view === "choices") throw new TypeError("Failed to fetch"); return reply(); };
    await fill(page, "Country", "Italia");
    expect([regions(page), countries(page)]).toEqual([[], 3]);
  });

  it("goes when the sign-in changes and the next person is refused", async () => {
    const page = await open();
    expect([regions(page), countries(page)]).toEqual([["Gard"], 3]);
    server.onRead = async () => Response.json({ code: "PEOPLE_AGE_NEEDED", message: "Confirm your age." }, { status: 403 });
    await sessionChanged();
    expect([regions(page), countries(page)]).toEqual([[], 1]);
  });
});

describe("the address", () => {
  it("leaves out what the server would refuse, so an odd link still opens", () => {
    expect(askedOf({ text: ["a", "b"], style: "blue", country: " France ", fromYear: "abc", toYear: "2010", order: "newest", cursor: "x", tenantId: ADA })).toEqual({ country: "France", toYear: "2010", order: "newest" });
    expect(askedOf({ fromYear: "2020", toYear: "2010", grape: "Syrah" })).toEqual({ grape: "Syrah" });
    expect(findAddress({})).toBe("/pilot/wines");
  });

  it("opens finding, adding or one wine", async () => {
    const at = async (params: Record<string, string>) => (await mount(await WinesPage({ searchParams: Promise.resolve(params) }))).querySelector("h1")!.textContent;
    expect([await at({}), await at({ add: "yes" }), await at({ id: "broken" })]).toEqual(["Wines", "Add a wine", "Wine"]);
  });
});
