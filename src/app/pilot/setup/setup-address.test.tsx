import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { goBackTo, namedNow, openAt } from "./address.test-helper";
import { SetupClient } from "./setup-client";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", async () => (await import("./address.test-helper")).navigation);

const id = (value: number) => `abcdef00-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venue = (n: number, venueName: string) => ({ venueId: id(n), venueName, places: [], listedWines: 1 });
const first = { businessId: id(1), businessName: "First Table", venues: [venue(11, "Dining room"), venue(12, "Bar")] };
const second = { businessId: id(2), businessName: "Second Table", venues: [venue(21, "Patio"), venue(22, "Cellar door")] };
const capabilities = { receive: true, correct: true, service: true, count: true, collection: false };
const contexts = () => status.owned.flatMap((item) => item.venues.map((place) => ({ kind: "business", tenantId: item.businessId, tenantName: item.businessName, venueId: place.venueId, venueName: place.venueName, capabilities, owner: true })));
const at = (business: number, place: number) => `/pilot/setup?businessId=${id(business)}&venueId=${id(place)}`;

let status: { version: 1; actor: string; owned: (typeof first)[]; otherAccess: boolean; accountId: string };
let posts: { url: string; body: Record<string, unknown> }[];
let answer: (url: string, body: Record<string, unknown>) => Response | Promise<Response>;
let root: Root, container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  status = { version: 1, actor: "active", owned: [first, second], otherAccess: false, accountId: id(90) };
  posts = [];
  answer = () => Response.json({ message: "Not now." }, { status: 400 });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { const body = JSON.parse(String(init.body)); posts.push({ url, body }); return answer(url, body); }
    return Response.json(url === "/api/pilot/setup" ? status : { contexts: contexts() });
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  openAt("/");
  vi.restoreAllMocks();
});

const settle = async () => { for (let turn = 0; turn < 3; turn += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); }); };
async function open(href: string) {
  openAt(href);
  await act(async () => root.render(<SetupClient />));
  await settle();
}
const field = (label: string) => [...container.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))?.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea");
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent?.includes(text))!;
async function fill(label: string, value: string) {
  const element = field(label)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
const heading = () => container.querySelector("#setup-restaurant")?.textContent;

describe("set up opens what its link names", () => {
  it.each([["as written", at(2, 22)], ["in capitals", `/pilot/setup?businessId=${id(2).toUpperCase()}&venueId=${id(22).toUpperCase()}`]])("adds wines at the named venue of the second restaurant, with ids %s", async (_how, href) => {
    await open(href);
    expect(heading()).toBe("Second Table");
    expect(field("Venue")!.value).toBe(id(22));
    await fill("Producer", "Example Estate");
    await fill("Wine", "Rouge");
    await act(async () => button("Add to the review list").click());
    await act(async () => button("Save 1 wine").click());
    await settle();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ url: "/api/pilot/setup/wines", body: { businessId: id(2), venueId: id(22) } });
  });

  it.each([
    ["a restaurant they don't own", at(7, 71)],
    ["an owned restaurant with another one's venue", at(2, 11)],
    ["an owned restaurant and no venue", `/pilot/setup?businessId=${id(2)}`],
    ["a venue and no restaurant", `/pilot/setup?venueId=${id(22)}`],
    ["a personal collection", `/pilot/setup?tenantId=${id(7)}`],
    ["two restaurants", `${at(2, 22)}&businessId=${id(1)}`],
    ["two venues", `${at(2, 22)}&venueId=${id(21)}`],
  ])("opens nothing for %s, and lets them choose", async (_what, href) => {
    await open(href);
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.textContent).toContain("This link doesn’t name a venue you own.");
    expect(field("Venue")!.value).toBe("");
    await fill("Venue", id(12));
    await settle();
    expect(heading()).toBe("First Table");
    expect(field("Venue")!.value).toBe(id(12));
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(12) });
  });

  it("asks nobody to choose when there is no venue to choose", async () => {
    status = { ...status, owned: [{ ...first, venues: [] }, { ...second, venues: [] }] };
    await open(at(7, 71));
    expect(container.textContent).toContain("This link doesn’t name a venue you own.");
    expect(container.textContent).not.toMatch(/choose/i);
    expect(field("Venue")).toBeUndefined();
  });

  it("moves the address with the pickers, and gives the team link the same ids", async () => {
    await open(at(1, 11));
    await fill("Restaurant", id(2));
    expect(heading()).toBe("Second Table");
    expect(namedNow()).toEqual({ businessId: id(2), venueId: id(21) });
    await fill("Venue", id(22));
    expect(namedNow()).toEqual({ businessId: id(2), venueId: id(22) });
    const team = [...container.querySelectorAll("a")].find((link) => link.textContent === "Give your team access");
    expect(team?.getAttribute("href")).toBe(`/pilot/team?businessId=${id(2)}&venueId=${id(22)}`);
  });

  it("stays put while something typed is unsaved, and says so until it is gone", async () => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    await fill("Restaurant", id(2));
    expect(heading()).toBe("First Table");
    expect(field("Restaurant")!.value).toBe(id(1));
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(11) });
    expect(container.textContent).toContain("This page has something unfinished.");
    await fill("Add rooms", "");
    await fill("Restaurant", id(2));
    expect(heading()).toBe("Second Table");
    expect(container.textContent).not.toContain("This page has something unfinished.");
  });

  it("opens a venue just added, without the check that closes Ask Terroir", async () => {
    await open(at(1, 11));
    const checks = vi.fn();
    window.addEventListener("terroir:session-changed", checks);
    answer = () => {
      status = { ...status, owned: [{ ...first, venues: [...first.venues, venue(13, "Terrace")] }, second] };
      return Response.json({ version: 1, kind: "add_venue", businessId: id(1), venueId: id(13), venueName: "Terrace", places: [], replayed: false });
    };
    await fill("New venue name", "Terrace");
    await act(async () => button("Add this venue").click());
    await settle();
    window.removeEventListener("terroir:session-changed", checks);
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(13) });
    expect(field("Venue")!.value).toBe(id(13));
    expect(checks).not.toHaveBeenCalled();
  });

  it("doesn't call a venue just added someone else's while the list is still being read", async () => {
    await open(at(1, 11));
    let list: (value: Response) => void = () => undefined;
    const added = { ...status, owned: [{ ...first, venues: [...first.venues, venue(13, "Terrace")] }, second] };
    answer = () => {
      vi.stubGlobal("fetch", vi.fn((url: string) => url === "/api/pilot/setup" ? new Promise<Response>((done) => { list = done; }) : Promise.resolve(Response.json({ contexts: [] }))));
      return Response.json({ version: 1, kind: "add_venue", businessId: id(1), venueId: id(13), venueName: "Terrace", places: [], replayed: false });
    };
    await fill("New venue name", "Terrace");
    await act(async () => button("Add this venue").click());
    await settle();
    const alert = [...container.querySelectorAll('[role="alert"]')].find((item) => !item.closest("[hidden]"));
    expect(alert).toBeUndefined();
    expect(field("Venue")!.value).toBe(id(11));
    await act(async () => list(Response.json(added)));
    await settle();
    expect(field("Venue")!.value).toBe(id(13));
    expect(field("Venue")!.closest("[hidden]")).toBeNull();
  });

  it("opens a restaurant just created, even from a link to somewhere they only work", async () => {
    status = { ...status, owned: [], otherAccess: true };
    await open(at(7, 71));
    answer = () => {
      status = { ...status, owned: [second] };
      return Response.json({ version: 1, kind: "create_restaurant", businessId: id(2), businessName: "Second Table", venueId: id(21), venueName: "Patio", places: [], replayed: false });
    };
    await fill("Restaurant name", "Second Table");
    await fill("First venue", "Patio");
    await act(async () => button("Create my restaurant").click());
    await settle();
    expect(namedNow()).toEqual({ businessId: id(2), venueId: id(21) });
    expect(heading()).toBe("Second Table");
  });

  it("does not move to another restaurant when the named one stops being theirs", async () => {
    await open(at(2, 21));
    status = { ...status, owned: [first] };
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await settle();
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).toContain("This link doesn’t name a venue you own.");
  });
});

const comeBack = async () => { await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); }); await settle(); };
const shownText = () => { const copy = container.cloneNode(true) as Element; copy.querySelectorAll("[hidden]").forEach((part) => part.remove()); return copy.textContent; };

describe("Back and Forward on set up", () => {
  it("follows the address when nothing is unfinished", async () => {
    await open(at(1, 11));
    await act(async () => goBackTo(at(2, 22)));
    expect(heading()).toBe("Second Table");
    expect(field("Venue")!.value).toBe(id(22));
  });

  it("keeps typed rooms at the venue they were typed for, and saves them only after someone stays", async () => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    await act(async () => goBackTo(at(2, 21)));
    expect(heading()).toBe("First Table");
    expect(field("Add rooms")!.value).toBe("Back store");
    expect(container.textContent).toContain("The address changed while something here was unfinished.");
    await act(async () => button("Save venue changes").click());
    await settle();
    expect(posts).toEqual([]);
    expect(container.textContent).toContain("Nothing is sent until you choose");
    await act(async () => button("Stay here").click());
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(11) });
    await act(async () => button("Save venue changes").click());
    await settle();
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({ businessId: id(1), venueId: id(11), places: ["Back store"] });
  });

  it("takes the words away when someone goes forward again, with the typing still there", async () => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    await act(async () => goBackTo(at(2, 21)));
    expect(container.textContent).toContain("The address changed while");
    await act(async () => goBackTo(at(1, 11)));
    expect(container.textContent).not.toContain("The address changed while");
    expect(field("Add rooms")!.value).toBe("Back store");
  });

  it("keeps the page while a save is on its way", async () => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    let done: (value: Response) => void = () => undefined;
    answer = () => new Promise<Response>((resolve) => { done = resolve; });
    await act(async () => button("Save venue changes").click());
    await act(async () => goBackTo(at(2, 21)));
    expect(heading()).toBe("First Table");
    await act(async () => done(Response.json({ version: 1, kind: "update_venue", businessId: id(1), venueId: id(11), venueName: "Dining room", places: [], replayed: false })));
    await settle();
    await act(async () => button("Open the other one").click());
    expect(heading()).toBe("Second Table");
  });
});

describe("a send the page refuses", () => {
  it("leaves the key of an earlier send with no answer alone, so trying that again can't add the venue twice", async () => {
    await open(at(1, 11));
    answer = () => Promise.reject(new TypeError("offline"));
    const add = async () => { await act(async () => button("Add this venue").click()); await settle(); };
    await fill("New venue name", "Terrace");
    await add();
    await fill("New venue name", "Deck");
    await act(async () => goBackTo(at(2, 21)));
    await add();
    expect(posts).toHaveLength(1);
    expect(document.activeElement?.textContent).toContain("Nothing is sent until you choose");
    await act(async () => button("Stay here").click());
    await fill("New venue name", "Terrace");
    await add();
    expect(posts).toHaveLength(2);
    expect(posts[1].body).toEqual(posts[0].body);
  });
});

describe("a late answer to adding a venue", () => {
  let done: (value: Response) => void;
  const added = () => {
    status = { ...status, owned: [{ ...first, venues: [...first.venues, venue(13, "Terrace")] }, second] };
    return Response.json({ version: 1, kind: "add_venue", businessId: id(1), venueId: id(13), venueName: "Terrace", places: [], replayed: false });
  };
  async function startAdding() {
    await open(at(1, 11));
    await fill("New venue name", "Terrace");
    answer = () => new Promise<Response>((resolve) => { done = resolve; });
    await act(async () => button("Add this venue").click());
  }
  const listed = () => [...(field("Venue") as HTMLSelectElement).options].map((option) => option.value);

  it("leaves rooms typed meanwhile where they are, and the new venue in the list", async () => {
    await startAdding();
    await fill("Add rooms", "Back store");
    await act(async () => done(added()));
    await settle();
    expect(field("Add rooms")!.value).toBe("Back store");
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(11) });
    expect(field("Venue")!.value).toBe(id(11));
    expect(listed()).toContain(id(13));
    expect(container.textContent).toContain("Your new venue is in the Venue list.");
  });

  it("leaves the page where it is while Ask Terroir is open over it, and the new venue in the list", async () => {
    await startAdding();
    const ask = document.createElement("div");
    ask.setAttribute("role", "dialog");
    ask.setAttribute("aria-modal", "true");
    document.body.append(ask);
    await act(async () => done(added()));
    await settle();
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(11) });
    expect(container.textContent).toContain("Your new venue is in the Venue list.");
    ask.remove();
    await fill("Venue", id(13));
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(13) });
    expect(container.textContent).not.toContain("Your new venue is in the Venue list.");
  });

  it("does not replace the address of a page someone is going back to", async () => {
    await startAdding();
    goBackTo(`/pilot/today?businessId=${id(2)}&venueId=${id(21)}`, false);
    await act(async () => done(added()));
    await settle();
    expect(window.location.pathname).toBe("/pilot/today");
    expect(namedNow()).toEqual({ businessId: id(2), venueId: id(21) });
  });

  it("does not replace a newer address on the same page", async () => {
    await startAdding();
    await act(async () => goBackTo(at(2, 21)));
    await act(async () => done(added()));
    await settle();
    expect(namedNow()).toEqual({ businessId: id(2), venueId: id(21) });
    expect(heading()).toBe("First Table");
    expect(listed()).toContain(id(13));
  });

  it("keeps what was typed meanwhile when the list can't be read, and opens nothing by itself later", async () => {
    await startAdding();
    await fill("Add rooms", "Back store");
    const working = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => init?.method === "POST" ? working(url, init) : Response.json({ message: "Setup is busy." }, { status: 503 }));
    await act(async () => done(added()));
    await settle();
    expect(shownText()).toContain("Anything you typed is still here.");
    expect(field("Add rooms")!.value).toBe("Back store");
    vi.mocked(fetch).mockImplementation(working);
    await act(async () => button("Try again").click());
    await settle();
    expect(field("Add rooms")!.value).toBe("Back store");
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(11) });
  });
});

describe("a failed account check on set up", () => {
  it("keeps typed rooms when the read after a save never finished", async () => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    await fill("Producer", "Example Estate");
    await fill("Wine", "Rouge");
    await act(async () => button("Add to the review list").click());
    const working = vi.mocked(fetch).getMockImplementation()!;
    let reads: () => Promise<Response> = () => new Promise<Response>(() => undefined);
    vi.mocked(fetch).mockImplementation(async (url, init) => init?.method === "POST"
      ? Response.json({ version: 1, kind: "add_wines", businessId: id(1), venueId: id(11), wines: [], added: 1, alreadyListed: 0, listedAgain: 0, replayed: false }) : reads());
    await act(async () => button("Save 1 wine").click());
    await settle();
    reads = async () => Response.json({ message: "Setup is busy." }, { status: 503 });
    await comeBack();
    expect(shownText()).toContain("Setup is busy. Anything you typed is still here.");
    vi.mocked(fetch).mockImplementation(working);
    await act(async () => button("Try again").click());
    await settle();
    expect(field("Add rooms")!.value).toBe("Back store");
  });

  it.each([401, 403])("still clears the page when the check answers %s", async (code) => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    vi.mocked(fetch).mockImplementation(async () => Response.json({ message: "No." }, { status: code }));
    await comeBack();
    expect(container.querySelector("form")).toBeNull();
  });

  it.each([["a link to somewhere they don't own", at(7, 71), "active"], ["an account that is turned off", at(1, 11), "disabled"]])("offers nothing to clear on %s", async (_what, href, actor) => {
    status = { ...status, actor };
    await open(href);
    vi.mocked(fetch).mockImplementation(async () => Response.json({ message: "Setup is busy." }, { status: 503 }));
    await comeBack();
    expect(shownText()).toContain("Setup is busy.");
    expect(shownText()).not.toContain("Anything you typed");
    expect(button("Clear what I typed")).toBeUndefined();
    expect(button("Try again")).toBeDefined();
  });
});

describe("words at the top of set up that have had their day", () => {
  const top = () => container.textContent!;
  it("go as soon as what was unfinished is cleared", async () => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    await fill("Restaurant", id(2));
    expect(top()).toContain("This page has something unfinished.");
    await fill("Add rooms", "");
    expect(top()).not.toContain("This page has something unfinished.");
  });
  it("stop calling anything unfinished once it isn't, and still let someone choose", async () => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    await act(async () => goBackTo(at(2, 21)));
    await fill("Add rooms", "");
    expect(top()).not.toContain("something here was unfinished");
    expect(top()).toContain("The address names another place than this page.");
    await act(async () => button("Open the other one").click());
    expect(heading()).toBe("Second Table");
  });
  it.each([["no longer owned", { owned: [second] }, "Second Table"], ["shown to an account that is turned off", { actor: "disabled" }, undefined]])("go when the venue is %s, and the page follows the address", async (_what, change, shown) => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    await act(async () => goBackTo(at(2, 21)));
    expect(button("Stay here")).toBeDefined();
    status = { ...status, ...change };
    await comeBack();
    await settle();
    expect(button("Stay here")).toBeUndefined();
    expect(top()).not.toContain("unfinished");
    expect(heading()).toBe(shown);
  });
  it("offer no buttons that do nothing while another page is opening, and go if it doesn't", async () => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    goBackTo(at(1, 11).replace("/setup", "/today"), false);
    await act(async () => button("Save venue changes").click());
    expect(posts).toHaveLength(0);
    expect(document.activeElement?.textContent).toBe("Another page is opening, so nothing was sent.");
    expect(button("Stay here")).toBeUndefined();
    goBackTo(at(1, 11), false);
    await act(async () => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(top()).not.toContain("Another page is opening");
  });
});

describe("the offer to clear what was typed on set up", () => {
  const failCheck = async () => {
    vi.mocked(fetch).mockImplementation(async () => Response.json({ message: "Setup is busy." }, { status: 503 }));
    await comeBack();
  };
  it.each([
    ["nothing", null, "", false], ["rooms", "Add rooms", "Back store", true], ["a new venue", "New venue name", "Terrace", true],
    ["a wine", "Producer", "Domaine Example", true], ["rows of wines", "Rows to read", "Domaine Example,Village Rouge,2020,750 ml", true],
  ])("is made only while a form here holds typing: %s", async (_what, label, value, offered) => {
    await open(at(1, 11));
    if (label) await fill(label, value);
    await failCheck();
    expect(container.textContent).toContain("Try again");
    expect(!!button("Clear what I typed")).toBe(offered);
    expect(container.textContent!.includes("Anything you typed is still here.")).toBe(offered);
  });
  it("goes with the typing", async () => {
    await open(at(1, 11));
    await fill("Add rooms", "Back store");
    await fill("Add rooms", "");
    await failCheck();
    expect(button("Clear what I typed")).toBeUndefined();
  });
});
