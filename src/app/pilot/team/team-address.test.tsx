import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { goBackTo, namedNow, openAt } from "../setup/address.test-helper";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { TeamClient } from "./team-client";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", async () => (await import("../setup/address.test-helper")).navigation);

const id = (value: number) => `abcdef00-0000-4000-8000-${String(value).padStart(12, "0")}`;
const venue = (n: number, venueName: string) => ({ venueId: id(n), venueName, places: [], listedWines: 0 });
const first = { businessId: id(1), businessName: "First Table", venues: [venue(11, "Dining room"), venue(12, "Bar")] };
const second = { businessId: id(2), businessName: "Second Table", venues: [venue(21, "Patio"), venue(22, "Cellar door")] };
const status = { version: 1, actor: "active", owned: [first, second], otherAccess: false, accountId: id(90) };
const person = (n: number, email: string) => ({ grantId: id(n), email, role: "server", scope: "venue", venueId: id(n === 31 ? 11 : 21), venueName: "Room", self: false, disabled: false, grantedAt: "2026-12-20T18:42:00Z" });
const teams: Record<string, unknown> = {
  [id(1)]: { version: 1, businessId: id(1), venues: first.venues.map(({ venueId, venueName }) => ({ venueId, venueName })), members: [person(31, "first@example.test")] },
  [id(2)]: { version: 1, businessId: id(2), venues: second.venues.map(({ venueId, venueName }) => ({ venueId, venueName })), members: [person(32, "second@example.test")] },
};
const at = (business: number, place: number) => `/pilot/team?businessId=${id(business)}&venueId=${id(place)}`;

let posts: Record<string, unknown>[];
let setup: () => Response | Promise<Response>;
let sent: () => Response | Promise<Response>;
let root: Root, container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  posts = [];
  setup = () => Response.json(status);
  sent = () => Response.json({ message: "Not now." }, { status: 400 });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return sent(); }
    if (url === "/api/pilot/setup") return setup();
    return Response.json(teams[new URL(url, "http://local.test").searchParams.get("businessId")!]);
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

const teamReads = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("/api/pilot/team?")).length;
const comeBack = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
const settle = async () => { for (let turn = 0; turn < 3; turn += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); }); };
async function open(href: string) {
  openAt(href);
  await act(async () => root.render(<TeamClient />));
  await settle();
}
const select = (label: string) => [...container.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))?.querySelector("select");
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text);
const email = () => container.querySelector<HTMLInputElement>("input[type=email]");
async function pick(label: string, value: string) {
  const element = select(label)!;
  await act(async () => { element.value = value; element.dispatchEvent(new Event("change", { bubbles: true })); });
}
async function typeEmail(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(email(), value);
    email()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("team opens what its link names", () => {
  it.each([["as written", at(2, 22)], ["in capitals", `/pilot/team?businessId=${id(2).toUpperCase()}&venueId=${id(22).toUpperCase()}`]])("gives access at the named venue of the second restaurant, with ids %s", async (_how, href) => {
    await open(href);
    expect(container.textContent).toContain("Give someone access to Second Table");
    expect(container.textContent).not.toContain("first@example.test");
    await typeEmail("new@example.test");
    await act(async () => button("Give access")!.click());
    await settle();
    expect(posts).toEqual([{ businessId: id(2), venueId: id(22), email: "new@example.test", role: "server" }]);
  });

  it.each([
    ["a restaurant they don't own", at(7, 71)],
    ["an owned restaurant with another one's venue", at(2, 11)],
    ["an owned restaurant and no venue", `/pilot/team?businessId=${id(2)}`],
    ["a venue and no restaurant", `/pilot/team?venueId=${id(22)}`],
    ["a personal collection", `/pilot/team?tenantId=${id(7)}`],
    ["two restaurants", `${at(2, 22)}&businessId=${id(1)}`],
    ["two venues", `${at(2, 22)}&venueId=${id(21)}`],
  ])("shows nobody's team for %s, and lets them choose", async (_what, href) => {
    await open(href);
    expect(email()).toBeNull();
    expect(teamReads()).toBe(0);
    expect(container.textContent).not.toContain("example.test");
    expect(container.textContent).toContain("This link doesn’t name a restaurant and venue you own.");
    expect(select("Restaurant")!.value).toBe("");
    await pick("Restaurant", id(2));
    await settle();
    expect(container.textContent).toContain("Who has access to Second Table");
    expect(namedNow()).toEqual({ businessId: id(2), venueId: id(21) });
  });

  it.each([["no venue", "", true], ["two venues", `&venueId=${id(21)}&venueId=${id(22)}`, false]])("opens a restaurant with no open venue only when the link names it alone: %s", async (_what, venues, opens) => {
    setup = () => Response.json({ ...status, owned: [first, { ...second, venues: [] }] });
    await open(`/pilot/team?businessId=${id(2)}${venues}`);
    expect(teamReads()).toBe(opens ? 1 : 0);
    expect(select("Restaurant")!.value).toBe(opens ? id(2) : "");
  });

  it("stays put while an email is typed, and says so until it is gone", async () => {
    await open(at(1, 11));
    await typeEmail("new@example.test");
    await pick("Restaurant", id(2));
    expect(select("Restaurant")!.value).toBe(id(1));
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(11) });
    expect(email()!.value).toBe("new@example.test");
    expect(container.textContent).toContain("This page has something unfinished.");
    await typeEmail("");
    await pick("Restaurant", id(2));
    await settle();
    expect(container.textContent).toContain("Who has access to Second Table");
    expect(container.textContent).not.toContain("This page has something unfinished.");
  });

  it("doesn't move to another restaurant when the named one stops being theirs", async () => {
    await open(at(2, 21));
    setup = () => Response.json({ ...status, owned: [first] });
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await settle();
    expect(email()).toBeNull();
    expect(container.textContent).not.toContain("example.test");
    expect(container.textContent).toContain("This link doesn’t name a restaurant and venue you own.");
  });
});

describe("choosing another restaurant's team", () => {
  it("does not leave a team while a removal is being sent, with nothing typed", async () => {
    await open(at(1, 11));
    sent = () => new Promise<Response>(() => undefined);
    await act(async () => button("Remove access")!.click());
    await act(async () => button("Yes, remove access")!.click());
    expect(posts).toHaveLength(1);
    expect(email()!.value).toBe("");
    await pick("Restaurant", id(2));
    await settle();
    expect(select("Restaurant")!.value).toBe(id(1));
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(11) });
    expect(container.textContent).toContain("Give someone access to First Table");
  });
});

describe("Back and Forward on team", () => {
  it("follows the address when nothing is unfinished", async () => {
    await open(at(1, 11));
    await act(async () => goBackTo(at(2, 22)));
    await settle();
    expect(container.textContent).toContain("Who has access to Second Table");
    expect(select("Venue")!.value).toBe(id(22));
  });

  it("loads the team when it goes from a wrong pair to a right one at the same restaurant", async () => {
    await open(at(2, 11));
    await act(async () => goBackTo(at(2, 21)));
    await settle();
    expect(container.textContent).toContain("second@example.test");
  });

  it.each([["another venue", at(1, 12)], ["another restaurant", at(2, 21)]])("keeps a typed invitation where it was started when the address goes to %s", async (_where, href) => {
    await open(at(1, 11));
    await typeEmail("new@example.test");
    await act(async () => goBackTo(href));
    await settle();
    expect(email()!.value).toBe("new@example.test");
    expect(select("Venue")!.value).toBe(id(11));
    expect(container.textContent).toContain("Give someone access to First Table");
    expect(container.textContent).toContain("The address changed while something here was unfinished.");
    await act(async () => button("Give access")!.click());
    await settle();
    expect(posts).toEqual([]);
    expect(container.textContent).toContain("Nothing is sent until you choose");
    await act(async () => button("Stay here")!.click());
    expect(namedNow()).toEqual({ businessId: id(1), venueId: id(11) });
    expect(container.textContent).not.toContain("The address changed while");
    await act(async () => button("Give access")!.click());
    await settle();
    expect(posts).toEqual([{ businessId: id(1), venueId: id(11), email: "new@example.test", role: "server" }]);
  });

  it("opens the other one once the invitation is cleared", async () => {
    await open(at(1, 11));
    await typeEmail("new@example.test");
    await act(async () => goBackTo(at(2, 22)));
    await act(async () => button("Open the other one")!.click());
    expect(email()!.value).toBe("new@example.test");
    await typeEmail("");
    await act(async () => button("Open the other one")!.click());
    await settle();
    expect(container.textContent).toContain("Who has access to Second Table");
    expect(namedNow()).toEqual({ businessId: id(2), venueId: id(22) });
    expect(button("Open the other one")).toBeUndefined();
  });

  it("sends nothing when the address has changed and the page hasn't heard of it yet", async () => {
    await open(at(1, 11));
    await act(async () => button("Remove access")!.click());
    goBackTo(at(2, 21), false);
    await act(async () => button("Yes, remove access")!.click());
    await settle();
    expect(posts).toEqual([]);
    expect(container.textContent).toContain("Who has access to Second Table");
  });
});

describe("a check that fails after the venue in the address changed", () => {
  const goThenType = async (href: string, from = at(1, 11)) => {
    await open(from);
    let fail: (value: Response) => void = () => undefined;
    setup = () => new Promise<Response>((done) => { fail = done; });
    await act(async () => goBackTo(href));
    if (email()) await typeEmail("new@example.test");
    setup = () => Response.json(status);
    await act(async () => fail(Response.json({ message: "Setup is busy." }, { status: 503 })));
    await settle();
  };
  it.each([
    ["from the same link", at(1, 11)], ["from a link in capitals", `/pilot/team?businessId=${id(1).toUpperCase()}&venueId=${id(11).toUpperCase()}`], ["from the bare address", "/pilot/team"],
  ])("keeps an email typed for another venue of the same restaurant, %s", async (_from, from) => {
    await goThenType(at(1, 12), from);
    expect(container.textContent).toContain("Setup is busy. Anything you typed is still here.");
    await act(async () => button("Try again")!.click());
    await settle();
    expect(email()!.value).toBe("new@example.test");
    expect(email()!.closest("[hidden]")).toBeNull();
    expect(select("Venue")!.value).toBe(id(12));
  });
  it.each([["a venue of another restaurant", at(1, 21), at(1, 11)], ["another restaurant", at(2, 21), at(1, 11)], ["another restaurant than the bare address opened", at(2, 21), "/pilot/team"]])("keeps no team on the page for %s", async (_what, href, from) => {
    await goThenType(href, from);
    expect(email()).toBeNull();
    expect(container.textContent).not.toContain("example.test");
  });
});

describe("another account found while a selection is kept", () => {
  it("keeps nothing of the earlier account's when its own list can't be read", async () => {
    await open(at(1, 11));
    await typeEmail("new@example.test");
    let reads = 0;
    setup = () => (reads += 1) === 1 ? Response.json({ ...status, accountId: id(91) }) : Response.json({ message: "Setup is busy." }, { status: 503 });
    await comeBack();
    await settle();
    expect(email()).toBeNull();
    expect(container.textContent).not.toContain("example.test");
  });
  const handOver = async (href: string) => {
    await open(at(1, 11));
    await typeEmail("new@example.test");
    await act(async () => goBackTo(href));
    vi.mocked(fetch).mockClear();
    setup = () => Response.json({ ...status, accountId: id(91) });
    await comeBack();
    await settle();
    await settle();
    return vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/pilot/team?"));
  };
  it("reads no team when the address names a wrong pair", async () => {
    expect(await handOver(at(2, 11))).toEqual([]);
    expect(email()).toBeNull();
    expect(container.textContent).toContain("This link doesn’t name a restaurant and venue you own.");
  });
  it("reads only the team the address names", async () => {
    expect(await handOver(at(2, 22))).toEqual([`/api/pilot/team?businessId=${id(2)}`]);
    expect(email()!.value).toBe("");
    expect(select("Venue")!.value).toBe(id(22));
  });
});

describe("a choice on team that isn't sent yet", () => {
  const choose = (scope: Element, role: string) => act(async () => scope.querySelector<HTMLInputElement>(`input[id$="-${role}"]`)!.click());
  const checked = () => container.querySelector<HTMLInputElement>("form input[type=radio]:checked")!.id;
  const held = () => container.textContent!.includes("The address changed while something here was unfinished.");
  const change = async (role: string) => {
    await act(async () => button("Change access")!.click());
    await choose(container.querySelector("[role=group]")!, role);
  };

  it("holds the page for a role chosen before the email, until it is back as it was", async () => {
    await open(at(1, 11));
    await choose(container.querySelector("form")!, "manager");
    await act(async () => goBackTo(at(2, 21)));
    expect(held()).toBe(true);
    expect(checked()).toBe("new-access-manager");
    await choose(container.querySelector("form")!, "server");
    await act(async () => button("Open the other one")!.click());
    await settle();
    expect(container.textContent).toContain("Who has access to Second Table");
  });
  it("holds the page for a venue chosen before the email", async () => {
    await open(at(1, 11));
    await pick("Venue", id(12));
    await act(async () => goBackTo(at(2, 21)));
    expect(held()).toBe(true);
    expect(select("Venue")!.value).toBe(id(12));
  });
  it("holds the page for a changed member access until it is cancelled, but not for one only opened", async () => {
    await open(at(1, 11));
    await act(async () => button("Change access")!.click());
    await act(async () => goBackTo(at(2, 21)));
    await settle();
    expect(container.textContent).toContain("Who has access to Second Table");
    await change("manager");
    await act(async () => goBackTo(at(1, 11)));
    expect(held()).toBe(true);
    expect(container.querySelector("[role=group]")).not.toBeNull();
    await act(async () => button("Keep as it is")!.click());
    await act(async () => button("Open the other one")!.click());
    await settle();
    expect(container.textContent).toContain("Who has access to First Table");
  });
  it("holds nothing once a member is an owner again, whatever venue was tried in between", async () => {
    const member = { ...person(33, "owner@example.test"), role: "owner", scope: "business", venueId: null, venueName: null };
    vi.mocked(fetch).mockImplementation(async (url) => Response.json(String(url) === "/api/pilot/setup" ? status : { ...teams[id(1)] as object, members: [member] }));
    openAt(at(1, 11));
    await act(async () => root.render(<TeamClient />));
    await settle();
    await change("manager");
    const venues = container.querySelector<HTMLSelectElement>("[role=group] select")!;
    await act(async () => { venues.value = id(12); venues.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await choose(container.querySelector("[role=group]")!, "owner");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });
  it("holds nothing once the access is given", async () => {
    sent = () => Response.json({ version: 1, kind: "team_set_access", businessId: id(1), venueId: id(12), role: "manager", grantId: id(70), outcome: "granted" });
    await open(at(1, 11));
    await typeEmail("new@example.test");
    await choose(container.querySelector("form")!, "manager");
    await pick("Venue", id(12));
    await act(async () => button("Give access")!.click());
    await settle();
    expect(container.textContent).toContain("Access given.");
    expect([email()!.value, checked(), select("Venue")!.value]).toEqual(["", "new-access-server", id(11)]);
    await act(async () => goBackTo(at(2, 21)));
    expect(held()).toBe(false);
  });
  const teamNow = (venues: typeof first.venues) => vi.mocked(fetch).mockImplementation(async (url) => Response.json(String(url) === "/api/pilot/setup"
    ? { ...status, owned: [{ ...first, venues }, second] } : { ...teams[id(1)] as object, venues: venues.map(({ venueId, venueName }) => ({ venueId, venueName })) }));
  it.each([
    ["the venue it started with closed", "/pilot/team", first.venues, [first.venues[1]], id(12)],
    ["the restaurant started with no open venue", "/pilot/team", [], [first.venues[1]], id(12)],
  ])("can be cleared, and then lets go of the page and sign-out, when %s", async (_what, href, before, after, venueThen) => {
    teamNow(before);
    openAt(href);
    await act(async () => root.render(<TeamClient />));
    await settle();
    expect(button("Clear")).toBeUndefined();
    teamNow(after);
    await comeBack();
    await settle();
    await pick("Venue", id(12));
    await typeEmail("new@example.test");
    await choose(container.querySelector("form")!, "manager");
    expect(requestWorkspaceNavigation("sign-out")).toBe(false);
    await act(async () => button("Clear")!.click());
    expect([email()!.value, checked(), select("Venue")!.value]).toEqual(["", "new-access-server", venueThen]);
    for (const place of ["/pilot", "sign-out"]) expect(requestWorkspaceNavigation(place)).toBe(true);
    expect(button("Clear")).toBeUndefined();
  });
  it("offers no Clear while the invitation is being sent", async () => {
    sent = () => new Promise<Response>(() => undefined);
    await open(at(1, 11));
    await typeEmail("new@example.test");
    expect(button("Clear")).toBeDefined();
    await act(async () => button("Give access")!.click());
    expect(button("Clear")).toBeUndefined();
  });
  it("can be cleared when a check fails", async () => {
    await open(at(1, 11));
    await choose(container.querySelector("form")!, "manager");
    await change("manager");
    setup = () => Response.json({ message: "Setup is busy." }, { status: 503 });
    await comeBack();
    await settle();
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await act(async () => button("Clear what I typed")!.click());
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });
});

describe("the offer to clear what was typed on team", () => {
  it.each([["nothing", false], ["an email", true]])("is made only while something here is unfinished: %s", async (what, offered) => {
    await open(at(1, 11));
    if (what === "an email") await typeEmail("new@example.test");
    setup = () => Response.json({ message: "Setup is busy." }, { status: 503 });
    await comeBack();
    await settle();
    expect(container.textContent).toContain("Setup is busy.");
    expect(!!button("Clear what I typed")).toBe(offered);
    expect(container.textContent!.includes("Anything you typed is still here.")).toBe(offered);
  });
});

describe("the words about something unfinished", () => {
  const refusePick = async () => {
    await open(at(1, 11));
    await typeEmail("new@example.test");
    await pick("Restaurant", id(2));
    expect(container.textContent).toContain("This page has something unfinished.");
  };
  it("go when the session changes", async () => {
    await refusePick();
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(container.textContent).toContain("Give someone access to First Table");
    expect(container.textContent).not.toContain("This page has something unfinished.");
  });
  it("go when a check finds another account", async () => {
    await refusePick();
    setup = () => Response.json({ ...status, accountId: id(91) });
    await comeBack();
    await settle();
    expect(email()!.value).toBe("");
    expect(container.textContent).not.toContain("This page has something unfinished.");
  });
});
