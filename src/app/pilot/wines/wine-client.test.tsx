import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import type { ReportButtonProps } from "../safety/report-button";
import type { WinePanelProps } from "../shell/wine-panels";
import WinesPage from "./page";
import { WineClient } from "./wine-client";
import { ADA, backToTab, BEN, button, installWinesServer, later, LINKED, NV, OLD_ID, own, PAGE, server, sessionChanged, uuid, visible, WINE, Y2019, Y2020 } from "./wines.test-helper";

vi.mock("next/link", () => ({ default: ({ children, scroll, ...props }: Record<string, unknown>) => createElement("a", { ...props, "data-scroll": String(scroll) }, children as ReactNode) }));
vi.mock("next/image", () => ({ default: () => createElement("img", { alt: "" }) }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
/** What the other lanes' parts were last given, and null while a part has not been on the page. */
const given = vi.hoisted(() => ({ panels: null as WinePanelProps | null, report: null as ReportButtonProps | null }));
vi.mock("../shell/wine-panels", () => ({ WinePanels: (props: WinePanelProps) => { given.panels = props; return "Panels"; } }));
vi.mock("../safety/report-button", () => ({ ReportButton: (props: ReportButtonProps) => { given.report = props; return "Report"; } }));

installWinesServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); router.replace.mockReset(); given.panels = null; given.report = null; });
const open = (id: string | null = WINE, edition: string | null = null) => mount(<WineClient id={id} edition={edition} />);

describe("a wine's page", () => {
  it("shows a visitor every fact with where it comes from, and offers to sign in", async () => {
    const page = await open(), text = visible(page);
    expect(page.querySelector("h1")!.textContent).toBe("Cuvée Modèle");
    for (const words of ["Clos Exemple", "StyleRed", "CountryFrance", "GrapesSyrah, Grenache", "Added by a member. Not checked yet.", "X-Wines, CC0 1.0. From its source, not checked."]) expect(text).toContain(words);
    const link = [...page.querySelectorAll("a")].find((one) => one.textContent === "Sign in")!;
    expect(link.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/wines?id=${WINE}`)}`);
    expect(text).not.toContain("Your wines on this page");
    expect(server.reads).toEqual([{ view: "wine", id: WINE }]);
    expect(given).toEqual({ panels: { wineId: WINE, editionId: null, accountId: null }, report: { item: { kind: "wine_page", id: WINE }, accountId: null } });
  });

  it("says how such a wine tastes, what goes with it and where it is from, and that none of it is about this bottle", async () => {
    const [style, country, grapes] = PAGE.facts;
    server.page = { ...PAGE, facts: [style, country, { field: "region", value: "Bordeaux", origin: country.origin }, grapes] };
    const page = await open(WINE, Y2019), text = visible(page), part = (id: string) => page.querySelector(`[aria-labelledby="${id}"]`)!.textContent;
    expect(text).toContain("Red · Bordeaux, France · Syrah, Grenache");
    expect(part("wine-taste")).toContain("Typical of red wine from Syrah and Grenache. From Terroir's wine guide, not a tasting of this bottle.");
    expect(part("wine-food")).toContain("Beef");
    expect(part("wine-serving")).toContain("15 to 18 °C (59 to 64 °F)");
    expect(part("wine-year")).toContain("In Bordeaux: Hot and dry");
    expect(part("wine-region")).toContain("Known for");
    expect(part("wine-grapes")).toContain("Called Shiraz in Australia");
  });

  it("guesses nothing for a wine without facts", async () => {
    server.page = { ...PAGE, facts: [] };
    const page = await open();
    for (const id of ["wine-taste", "wine-food", "wine-serving", "wine-year", "wine-region", "wine-grapes"]) expect(page.querySelector(`#${id}`)).toBeNull();
    expect(page.querySelector("img")).toBeNull();
  });

  it("says once where the page comes from, and again only in a part with something from elsewhere", async () => {
    const said = (text: string) => text.split("Added by a member. Not checked yet.").length - 1;
    const [style, country] = PAGE.facts, [first] = PAGE.vintages;
    expect(said(visible(await open()))).toBe(3);
    server.page = { ...PAGE, facts: [style, country], vintages: [first] };
    expect(said(visible(await open()))).toBe(1);
  });

  it("gives each vintage an address, and passes the chosen one on", async () => {
    const page = await open(WINE, Y2020);
    const choices = [...page.querySelectorAll("ul a")].map((one) => [one.textContent, one.getAttribute("href"), one.getAttribute("aria-current")]);
    const at = (edition: string) => `/pilot/wines?id=${WINE}&edition=${edition}`;
    expect(choices).toEqual([["All", `/pilot/wines?id=${WINE}`, null], ["2019", at(Y2019), null], ["2020", at(Y2020), "true"], ["Non-vintage", at(NV), null]]);
    expect(given.panels).toEqual({ wineId: WINE, editionId: Y2020, accountId: null });
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("says so when the vintage in the link isn't on the page", async () => {
    expect(visible(await open(WINE, uuid(77)))).toContain("This page doesn't list the vintage in that link");
    expect(given.panels!.editionId).toBeNull();
  });

  it("puts the page that stays in the address when an old id was merged", async () => {
    await open(OLD_ID, Y2019);
    expect(router.replace).toHaveBeenCalledWith(`/pilot/wines?id=${WINE}&edition=${Y2019}`, { scroll: false });
  });

  it("says that a wine without facts or vintages has none", async () => {
    server.page = { ...PAGE, facts: [], vintages: [] };
    const text = visible(await open());
    expect(text).toContain("Nobody has added its style, place or grapes yet.");
    expect(text).toContain("Nobody has added a vintage yet.");
  });

  it.each([["a wine that isn't there", uuid(9)], ["a broken link", null]])("answers %s in words", async (_, id) => {
    const page = await open(id);
    expect(page.querySelector("h1")!.textContent).toBe("Wine");
    expect(visible(page)).toContain("We can't find that wine");
  });

  it("reads again after a fault", async () => {
    server.onRead = async () => Response.json({}, { status: 503 });
    const page = await open();
    expect(page.querySelector('[role="alert"]')!.textContent).toBe("Terroir can't answer right now. Try again in a moment.");
    server.onRead = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(page.querySelector("h1")!.textContent).toBe("Cuvée Modèle");
  });

  it("offers no second try for what is not built", async () => {
    server.onRead = async () => Response.json({ code: "not_ready", message: "This isn't ready yet." }, { status: 503 });
    const page = await open();
    expect(visible(page)).toContain("This isn't ready yet.");
    expect(page.querySelector("button")).toBeNull();
  });
});

describe("whose page it is", () => {
  const withBottle = () => { server.account = ADA; server.wines = [own(5, { name: "Private Bottle", wine: LINKED })]; };

  it("hides what is the reader's own while it asks who is back, and keeps the facts", async () => {
    withBottle();
    const page = await open(), gate = later();
    expect(visible(page)).toContain("Private Bottle");
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    await backToTab();
    expect(visible(page)).not.toContain("Private Bottle");
    expect(visible(page)).toContain("Checking your account…");
    expect(visible(page)).toContain("CountryFrance");
    await gate.release();
    expect(visible(page)).toContain("Private Bottle");
  });

  it("doesn't show it again before it has been read again, because it may be over", async () => {
    withBottle();
    const page = await open();
    server.onRead = async (reply, { view }) => view === "mine" ? Response.json({}, { status: 503 }) : reply();
    await backToTab();
    expect(visible(page)).toContain("Your wines on this page");
    expect(page.textContent).not.toContain("Private Bottle");
  });

  it("reads it again when a later try finds out who is here", async () => {
    withBottle();
    const page = await open();
    server.onRead = async () => Response.json({}, { status: 503 });
    await backToTab();
    server.onRead = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(visible(page)).toContain("Private Bottle");
    expect(visible(page)).not.toContain("Try again");
  });

  it("takes an open sheet aside while the way on is a button behind it", async () => {
    withBottle();
    const page = await open(), sheet = document.createElement("dialog"), told = vi.fn();
    Object.assign(sheet, { showModal() { sheet.setAttribute("open", ""); }, close() { sheet.removeAttribute("open"); } });
    sheet.addEventListener("close", told);
    page.querySelector("section[aria-labelledby]")!.append(sheet);
    sheet.showModal();
    server.onRead = async () => Response.json({}, { status: 503 });
    await backToTab();
    expect(sheet.hasAttribute("open")).toBe(false);
    server.onRead = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(sheet.hasAttribute("open")).toBe(true);
    expect(told).not.toHaveBeenCalled();
  });

  it("says why when it can't find out who is here after a session change", async () => {
    withBottle();
    const page = await open();
    server.onRead = async () => Response.json({}, { status: 503 });
    await sessionChanged();
    expect(visible(page)).toContain("Terroir can't answer right now.");
    expect(visible(page)).not.toContain("Checking your account…");
  });

  it("shows no failure of a first read while it asks again", async () => {
    server.onRead = async () => Response.json({}, { status: 503 });
    const page = await open(), gate = later();
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    await backToTab();
    expect(visible(page)).toBe("WineLoading…");
    await gate.release();
    expect(visible(page)).toContain("Cuvée Modèle");
  });

  it("doesn't repeat an old failure while it asks again", async () => {
    withBottle();
    const page = await open(), gate = later();
    server.onRead = async () => Response.json({}, { status: 503 });
    await sessionChanged();
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    await sessionChanged();
    expect(visible(page)).toContain("Checking your account…");
    expect(visible(page)).not.toContain("Terroir can't answer right now.");
    await gate.release();
    expect(visible(page)).toContain("Private Bottle");
  });

  it("sends a member whose age answer is out of date to their profile", async () => {
    server.onRead = async () => Response.json({ code: "PEOPLE_AGE_NEEDED", message: "Confirm that you are 21 or older to see this." }, { status: 403 });
    const page = await open();
    expect([...page.querySelectorAll("a")].map((one) => one.getAttribute("href"))).toEqual(["/pilot/people/me"]);
    expect(page.querySelector("button")).toBeNull();
  });

  it("keeps it hidden when that can't be checked", async () => {
    withBottle();
    const page = await open();
    server.onRead = async () => Response.json({}, { status: 503 });
    await backToTab();
    expect(visible(page)).not.toContain("Private Bottle");
    expect(visible(page)).toContain("CountryFrance");
    expect([...page.querySelectorAll('[role="alert"]')].filter((one) => !one.closest("[hidden]"))).toHaveLength(1);
  });

  it.each([["signed out", null], ["changed to someone else", BEN]])("drops it at once when the person %s", async (_, account) => {
    withBottle();
    const page = await open(), gate = later();
    Object.assign(server, { account, wines: [] });
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    await sessionChanged();
    // Not only hidden: the next person can't find it in the page either.
    expect(page.textContent).not.toContain("Private Bottle");
    await gate.release();
    expect(page.textContent).not.toContain("Private Bottle");
    expect(given.panels!.accountId).toBe(account);
  });

  it("never shows the wines of someone who signed in between two reads", async () => {
    server.account = ADA;
    server.onRead = async (reply, { view }) => {
      if (view === "mine" && server.account === ADA) { server.account = BEN; server.wines = [own(6, { name: "Of Ben", wine: LINKED })]; }
      return reply();
    };
    const page = await open();
    // The page started over for the new person, and what is theirs is shown only as theirs.
    expect(given.panels!.accountId).toBe(BEN);
    expect(server.reads.filter(({ view }) => view === "wine")).toHaveLength(2);
    expect(visible(page)).toContain("Of Ben");
  });
});

describe("the address", () => {
  const at = async (query: Record<string, string | string[]>) => visible(await mount(await WinesPage({ searchParams: Promise.resolve(query) })));
  it("opens a page by its id", async () => { expect(await at({ id: WINE, edition: "x" })).toContain("Cuvée Modèle"); });
  it("says so when the vintage in the link can't be read", async () => {
    for (const edition of ["x", [Y2019, Y2020]]) expect(await at({ id: WINE, edition })).toContain("This page doesn't list the vintage in that link");
    expect(await at({ id: WINE })).not.toContain("vintage in that link");
  });
  it("takes no id twice, and none that isn't one", async () => {
    expect(await at({ id: [WINE, OLD_ID] })).toContain("We can't find that wine");
    expect(await at({ id: "7" })).toContain("We can't find that wine");
    expect(server.reads).toEqual([]);
  });
});
