import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { consumerTabs, isCurrent, publicEntries, sectionsAt, shownWorkspace } from "./consumer-tabs";
import { LANE_ENTRIES, type LaneEntries } from "./lane-entries";
import type { LaneEntry } from "./lane-entry";
import { manageEntries, workEntries } from "./navigation-entries";
import { TabSections } from "./tab-sections";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const none = { receive: false, correct: false, service: false, count: false, collection: false };
const personal: WorkspaceContext = { kind: "personal", tenantId: id(3), tenantName: "Private cellar", venueId: null, capabilities: { ...none, collection: true } };
const noCollection: WorkspaceContext = { ...personal, capabilities: none };
const venue: WorkspaceContext = { kind: "business", tenantId: id(1), tenantName: "Example group", venueId: id(2), venueName: "Dining room", capabilities: { receive: true, correct: true, service: true, count: true, collection: false } };
const scope = `?tenantId=${id(3)}`;

type Lane = keyof LaneEntries;
const ALL = Object.keys(LANE_ENTRIES) as Lane[];
/** Example words and places, held here: a lane may change its own `entry.ts` without turning these tests red. */
const PLACES: Record<Lane, Omit<LaneEntry, "ready">> = {
  bottles: { path: "/pilot/collection", label: "Bottles", also: ["/pilot/bottles"] },
  clubs: { path: "/pilot/clubs", label: "Clubs" },
  feed: { path: "/pilot/feed", label: "Feed" },
  inbox: { path: "/pilot/inbox", label: "Inbox" },
  label: { path: "/pilot/label", label: "Scan a label" },
  learn: { path: "/pilot/learn", label: "Learn" },
  market: { path: "/pilot/market", label: "Market" },
  people: { path: "/pilot/people/me", label: "Profile" },
  producers: { path: "/pilot/producers", label: "Producers" },
  safety: { path: "/pilot/safety", label: "Safety" },
  storage: { path: "/pilot/storage", label: "Storage" },
  story: { path: "/pilot/story", label: "Story" },
  wines: { path: "/pilot/wines", label: "Wines" },
};
/** The lanes with exactly these ones ready. */
const ready = (...on: Lane[]): LaneEntries =>
  Object.fromEntries(ALL.map((lane) => [lane, { ...PLACES[lane], ready: on.includes(lane) }])) as LaneEntries;
const names = (entries: { label: string }[]) => entries.map((entry) => entry.label);

describe("a person's own tabs", () => {
  it("keeps today's two links, exactly, while no lane is ready", () => {
    expect(consumerTabs(personal, ready()).map(({ label, href, sections }) => [label, href, sections])).toEqual([
      ["Collection", `/pilot/collection${scope}`, []], ["Discover", `/pilot/discovery${scope}`, []],
    ]);
    expect(names(consumerTabs(noCollection, ready()))).toEqual(["Discover"]);
  });

  it("shows Home, Cellar, Discover, Inbox and Me when every lane is ready, each opening its first place", () => {
    const tabs = consumerTabs(personal, ready(...ALL));
    expect(tabs.map(({ label, href }) => [label, href])).toEqual([
      ["Home", `/pilot/feed${scope}`], ["Cellar", `/pilot/collection${scope}`], ["Discover", `/pilot/wines${scope}`],
      ["Inbox", `/pilot/inbox${scope}`], ["Me", `/pilot/people/me${scope}`],
    ]);
    expect(tabs.map(({ sections }) => names(sections))).toEqual([
      ["Feed", "Story"], ["Bottles", "Storage", "Scan a label"], ["Wines", "Producers", "Clubs", "Market", "Learn", "Find a wine"], ["Inbox"], ["Profile", "Safety"],
    ]);
  });

  it("shows a tab as soon as one of its lanes is ready, and only the places that work", () => {
    const tabs = consumerTabs(personal, ready("story", "safety"));
    expect(names(tabs)).toEqual(["Home", "Collection", "Discover", "Me"]);
    expect(tabs.map(({ sections }) => names(sections))).toEqual([["Story"], [], [], ["Safety"]]);
  });

  it("opens today's page first until the tab's own first lane is ready", () => {
    const [cellar, discover] = consumerTabs(personal, ready("storage", "clubs"));
    expect([cellar.label, cellar.href, names(cellar.sections)]).toEqual(["Cellar", `/pilot/collection${scope}`, ["Collection", "Storage"]]);
    expect([discover.label, discover.href, names(discover.sections)]).toEqual(["Discover", `/pilot/discovery${scope}`, ["Find a wine", "Clubs"]]);
    const [later] = consumerTabs(personal, ready("wines", "clubs")).filter(({ label }) => label === "Discover");
    expect([later.href, names(later.sections)]).toEqual([`/pilot/wines${scope}`, ["Wines", "Clubs", "Find a wine"]]);
  });

  it("hides the whole cellar from a workspace without a collection", () => {
    expect(names(consumerTabs(noCollection, ready(...ALL)))).toEqual(["Home", "Discover", "Inbox", "Me"]);
  });

  it("leaves the restaurant's tabs alone", () => {
    expect(names(workEntries(venue))).toEqual(["Today", "Service", "Receive", "Count", "Discover"]);
    expect(workEntries(venue).at(-1)?.href).toMatch(/^\/pilot\/discovery\?businessId=/u);
    expect([...workEntries(venue), ...manageEntries(venue)].every((entry) => entry.also === undefined)).toBe(true);
    expect(sectionsAt("/pilot/discovery", venue, ready(...ALL))).toBeNull();
  });
});

describe("a lane's entry", () => {
  /** The type import and one object of texts and yes or no, and nothing else: no other import, re-export, directive or call. */
  const plainData = /^import type \{ LaneEntry \} from "\.\.\/shell\/lane-entry";\s+export const entry: LaneEntry = \{(?:"[^"\n]*"|\b(?:path|label|ready|also|true|false)\b|[\s:,[\]])*\};$/u;
  const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu, "").trim();
  const read = (lane: string) => withoutComments(readFileSync(resolve(process.cwd(), `src/app/pilot/${lane}/entry.ts`), "utf8"));

  it.each(ALL)("of %s is plain data, because every pilot screen loads it, restaurant ones too", (lane) => {
    expect(read(lane)).toMatch(plainData);
  });

  it.each([
    'export { WinePanels } from "../shell/wine-panels";', 'export * from "../shell/wine-panels";', 'import"../shell/wine-panels";',
    'import { WinePanels } from "../shell/wine-panels";', 'const later = () => import("../shell/wine-panels");',
  ])("would not pass with %s", (line) => {
    expect(`${read("feed")}\n${line}`).not.toMatch(plainData);
    expect(`${line}\n${read("feed")}`).not.toMatch(plainData);
  });

  it("would not pass with a computed value or a directive", () => {
    expect(read("feed").replace(/ready: \w+/u, 'ready: process.env.NODE_ENV === "development"')).not.toMatch(plainData);
    expect(`"use client";\n${read("feed")}`).not.toMatch(plainData);
  });
});

describe("where a person is", () => {
  const open = (pathname: string, lanes = ready(...ALL)) => names(consumerTabs(personal, lanes).filter((tab) => isCurrent(tab, pathname)));

  it.each([
    ["/pilot/feed", "Home"], ["/pilot/feed/post", "Home"], ["/pilot/story", "Home"],
    ["/pilot/collection", "Cellar"], ["/pilot/bottles", "Cellar"], ["/pilot/storage/unit", "Cellar"], ["/pilot/label", "Cellar"],
    ["/pilot/wines", "Discover"], ["/pilot/discovery", "Discover"], ["/pilot/producers/manage", "Discover"], ["/pilot/clubs/event", "Discover"], ["/pilot/market/listing", "Discover"], ["/pilot/learn/lesson", "Discover"],
    ["/pilot/inbox/chat", "Inbox"], ["/pilot/people/me", "Me"], ["/pilot/safety/desk", "Me"],
  ])("marks %s as inside %s", (pathname, tab) => expect(open(pathname)).toEqual([tab]));

  it.each(["/pilot", "/pilot/people", "/pilot/people/join", "/pilot/account", "/pilot/feedback", "/pilot/age"])("marks no tab on %s", (pathname) => {
    expect(open(pathname)).toEqual([]);
  });

  it("marks a restaurant tab on its exact page only", () => {
    const at = (pathname: string) => names(workEntries(venue).filter((entry) => isCurrent(entry, pathname)));
    expect(at("/pilot/service")).toEqual(["Service"]);
    expect(at("/pilot/service/other")).toEqual([]);
  });

  it("offers a second row only inside a tab with more than one place", () => {
    expect(names(sectionsAt("/pilot/feed/post", personal, ready(...ALL))!.sections)).toEqual(["Feed", "Story"]);
    expect(sectionsAt("/pilot/inbox", personal, ready(...ALL))).toBeNull();
    expect(sectionsAt("/pilot/collection", personal, ready())).toBeNull();
    expect(sectionsAt("/pilot/account", personal, ready(...ALL))).toBeNull();
    expect(sectionsAt("/pilot/feed", null, ready(...ALL))).toBeNull();
  });

  it("names the row after its tab and marks the open place", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => root.render(<TabSections tab={sectionsAt("/pilot/storage/unit", personal, ready(...ALL))!} pathname="/pilot/storage/unit" />));
    expect(container.querySelector("nav")?.getAttribute("aria-label")).toBe("Inside Cellar");
    expect([...container.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href"), link.getAttribute("aria-current")])).toEqual([
      ["Bottles", `/pilot/collection${scope}`, null], ["Storage", `/pilot/storage${scope}`, "page"], ["Scan a label", `/pilot/label${scope}`, null],
    ]);
    await act(async () => root.unmount());
  });

  it("asks before leaving through the second row, with the link's own address", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const asked = vi.fn((event: Event) => { event.preventDefault(); return (event as CustomEvent<{ destination: string }>).detail.destination; });
    window.addEventListener("terroir:workspace-navigation", asked);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => root.render(<TabSections tab={sectionsAt("/pilot/storage", personal, ready(...ALL))!} pathname="/pilot/storage" />));
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { [...container.querySelectorAll("a")].at(-1)!.dispatchEvent(click); });
    expect([click.defaultPrevented, asked.mock.results.map(({ value }) => value)]).toEqual([true, [`/pilot/label${scope}`]]);
    window.removeEventListener("terroir:workspace-navigation", asked);
    await act(async () => root.unmount());
    container.remove();
  });
});

describe("the workspace the shell shows", () => {
  const second: WorkspaceContext = { ...personal, tenantId: id(4), tenantName: "Second cellar" };
  const shown = (address: string, contexts: WorkspaceContext[]) => {
    const { pathname, searchParams } = new URL(address, "https://terroir.example");
    return shownWorkspace(pathname, contexts, searchParams);
  };

  it("is the person's one cellar on a consumer link that names none", () => {
    for (const page of ["/pilot/feed", "/pilot/wines?id=example", "/pilot/clubs/event"]) expect(shown(page, [venue, personal]), page).toBe(personal);
    expect(shown("/pilot/feed", [venue, personal, second])).toBeNull();
    expect(shown("/pilot/feed", [venue])).toBe(venue);
  });

  it.each(["tenantId=", "businessId=", "venueId=", `businessId=${id(1)}`, `venueId=${id(2)}`, `tenantId=${id(3)}&tenantId=${id(3)}`, `businessId=${id(1)}&venueId=${id(2)}&tenantId=${id(3)}`])("is nobody's when the link names one badly: %s", (query) => {
    expect(shown(`/pilot/feed?${query}`, [venue, personal])).toBeNull();
  });

  it.each(["/pilot", "/pilot/collection", "/pilot/discovery", "/pilot/service"])("is still asked for on %s, which reads the address itself", (page) => {
    expect(shown(page, [venue, personal])).toBeNull();
  });
});

describe("places to look round without an account", () => {
  it("lists Discover, Producers, Clubs and Learn once they are ready, with no workspace in the address", () => {
    expect(publicEntries(ready(...ALL)).map(({ label, href }) => [label, href])).toEqual([
      ["Discover", "/pilot/wines"], ["Producers", "/pilot/producers"], ["Clubs", "/pilot/clubs"], ["Learn", "/pilot/learn"],
    ]);
    expect(names(publicEntries(ready("clubs", "feed", "market", "inbox")))).toEqual(["Clubs"]);
    expect(publicEntries(ready())).toEqual([]);
  });
});
