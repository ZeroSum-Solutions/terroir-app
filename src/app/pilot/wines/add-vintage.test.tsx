import { act, createElement, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import { WineClient } from "./wine-client";
import { ADA, BEN, button, installWinesServer, later, LINKED, NEW, own, PAGE, refusal, server, sessionChanged, visible, WINE, Y2019 } from "./wines.test-helper";

vi.mock("next/link", () => ({ default: ({ children, scroll: _, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/image", () => ({ default: () => createElement("img", { alt: "" }) }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../shell/wine-panels", () => ({ WinePanels: () => null }));
vi.mock("../safety/report-button", () => ({ ReportButton: () => null }));

installWinesServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); router.push.mockReset(); router.replace.mockReset(); });

const open = (account: string | null = ADA) => { server.account = account; return mount(<WineClient id={WINE} edition={null} />); };
const fold = (page: Element) => page.querySelector("details")!, form = (page: Element) => fold(page).querySelector("form")!;
const field = (page: Element, name: string) => form(page).elements.namedItem(name) as HTMLInputElement;
async function give(page: Element, year: string) {
  await act(async () => { fold(page).open = true; field(page, "year").value = year; field(page, "year").dispatchEvent(new Event("input", { bubbles: true })); });
}
const press = (page: Element) => act(async () => { form(page).requestSubmit(); });
async function add(page: Element, year: string) { await give(page, year); await press(page); }
const at = (edition: string) => [`/pilot/wines?id=${WINE}&edition=${edition}`, { scroll: false }];
const alert = (page: Element) => form(page).querySelector('[role="alert"]')?.textContent ?? null;

describe("adding a vintage that a page lacks", () => {
  it("asks a visitor to sign in first", async () => {
    const page = await open(null);
    expect(page.querySelector("details")).toBeNull();
    expect(visible(page)).toContain("Sign in to link yours to this page, or to add a vintage that is missing.");
  });

  it("adds the year, opens it and says so", async () => {
    const page = await open();
    await add(page, "2016");
    expect(server.sent).toEqual([{ kind: "add_vintage", wineId: WINE, vintage: 2016 }]);
    expect(router.push.mock.calls).toEqual([at(NEW)]);
    expect(page.querySelector("details")!.open).toBe(false);
    expect(document.activeElement!.textContent).toBe("2016 is on this page now.");
    expect(field(page, "year").value).toBe("");
  });

  it("never says that the page lacks the new year while that is being read", async () => {
    server.account = ADA;
    /** As Next does, a new address draws the page again. */
    function Address() {
      const [edition, setEdition] = useState<string | null>(null);
      router.push.mockImplementation((href: string) => setEdition(new URL(href, "http://local.test").searchParams.get("edition")));
      return <WineClient id={WINE} edition={edition} />;
    }
    const page = await mount(<Address />), gate = later();
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    await add(page, "2016");
    for (const isRead of [false, true]) {
      if (isRead) await gate.release();
      expect(visible(page)).toContain("2016 is on this page now.");
      expect(visible(page)).not.toContain("doesn't list the vintage");
    }
    expect(page.querySelector('ul [aria-current="true"]')!.textContent).toBe("2016");
  });

  it("adds the non-vintage, and asks for it only while the page has none", async () => {
    expect(field(await open(), "nonVintage")).toBeNull();
    server.page = { ...PAGE, vintages: [] };
    const page = await open();
    field(page, "nonVintage").checked = true;
    await press(page);
    expect(server.sent).toEqual([{ kind: "add_vintage", wineId: WINE, vintage: "non_vintage" }]);
    expect(visible(page)).toContain("The non-vintage is on this page now.");
  });

  it("says that a label can have no year only where that can be answered", async () => {
    server.page = { ...PAGE, vintages: [] };
    const page = await open();
    await add(page, "");
    expect(visible(form(page))).toContain("Give the year on the label, or say that it has none.");
  });

  it("opens a year that the page has, and sends nothing", async () => {
    const page = await open();
    await add(page, "2019");
    expect(server.sent).toEqual([]);
    expect(router.push.mock.calls).toEqual([at(Y2019)]);
    expect(visible(page)).toContain("2019 was on this page already.");
  });

  it("says so when somebody else added it meanwhile", async () => {
    const page = await open();
    server.page = { ...PAGE, vintages: [{ ...PAGE.vintages[0], editionId: NEW, vintage: 2016 }] };
    await add(page, "2016");
    expect(visible(page)).toContain("2016 was on this page already.");
    expect(router.push.mock.calls).toEqual([at(NEW)]);
  });

  it.each([["", "Give the year on the label."], ["16", "Give a year between 1800 and 2200."], ["2O16", "Give a year between 1800 and 2200."]])("asks again for %j", async (year, words) => {
    const page = await open();
    await add(page, year);
    expect(visible(form(page))).toContain(words);
    expect(document.activeElement).toBe(field(page, "year"));
    expect(field(page, "year").getAttribute("aria-invalid")).toBe("true");
    await give(page, "2016");
    expect(visible(form(page))).not.toContain(words);
    expect(server.sent).toEqual([]);
  });

  it("keeps the year after a refusal, so that it can be put right", async () => {
    const page = await open();
    server.onSend = async () => refusal("WINES_YEAR_AHEAD");
    await add(page, "2199");
    expect(alert(page)).toBe("That vintage is still to come. Check the year. Nothing was saved.");
    expect(document.activeElement!.textContent).toBe(alert(page));
    expect(field(page, "year").value).toBe("2199");
    expect(field(page, "year").disabled).toBe(false);
    await give(page, "2016");
    expect(alert(page)).toBeNull();
    server.onSend = async (reply) => reply();
    await press(page);
    expect(visible(page)).toContain("2016 is on this page now.");
    await give(page, "2015");
    expect(visible(page)).not.toContain("2016 is on this page now.");
  });

  it("opens again for a refusal when it was folded meanwhile", async () => {
    const page = await open(), gate = later();
    server.onSend = async () => { await gate.wait; return refusal("WINES_YEAR_AHEAD"); };
    await add(page, "2199");
    fold(page).open = false;
    await gate.release();
    expect(fold(page).open).toBe(true);
    expect(document.activeElement!.textContent).toBe(alert(page));
  });

  it("leads to what is missing for somebody who hasn't joined", async () => {
    const page = await open();
    server.onSend = async () => Response.json({ code: "PEOPLE_NOT_JOINED", message: "Finish joining first." }, { status: 403 });
    await add(page, "2016");
    expect([...form(page).querySelectorAll("a")].map((one) => [one.textContent, one.getAttribute("href")])).toEqual([["Finish joining", "/pilot/people/join"]]);
  });

  it("sends the same thing again after a lost answer", async () => {
    const page = await open();
    server.onSend = async (reply) => { reply(); throw new TypeError("Failed to fetch"); };
    await add(page, "2016");
    expect(alert(page)).toContain("we don't know if this was saved");
    expect(field(page, "year").disabled).toBe(true);
    server.onSend = async (reply) => reply();
    await click(button(page, "Try again"));
    expect(server.sent).toHaveLength(2);
    expect(new Set(server.keys).size).toBe(1);
    expect(new Set(server.sent.map((one) => JSON.stringify(one))).size).toBe(1);
    expect(router.push.mock.calls).toEqual([at(NEW)]);
    expect(field(page, "year").disabled).toBe(false);
  });

  it("sends one press once", async () => {
    const page = await open(), gate = later();
    server.onSend = async (reply) => { await gate.wait; return reply(); };
    await add(page, "2016");
    expect(button(page, "Adding…").disabled).toBe(true);
    await press(page);
    await gate.release();
    expect(server.sent).toHaveLength(1);
  });

  it("leaves the focus with somebody who has gone on", async () => {
    const page = await open(), gate = later(), other = [...page.querySelectorAll<HTMLElement>("ul a")][0];
    server.onSend = async (reply) => { await gate.wait; return reply(); };
    await add(page, "2016");
    other.focus();
    await gate.release();
    expect(visible(page)).toContain("2016 is on this page now.");
    expect(document.activeElement).toBe(other);
  });

  it("starts over when somebody else is signed in, and sends nothing for them", async () => {
    const page = await open();
    server.account = BEN;
    await add(page, "2016");
    expect(field(page, "year").value).toBe("");
    expect(visible(page)).not.toContain("2016");
    expect(router.push).not.toHaveBeenCalled();
  });

  it.each([["somebody else is signed in", BEN], ["the sign-in has ended", null]])("hides what is the last person's own once the server says that %s", async (_, account) => {
    server.wines = [own(5, { name: "Private Bottle", wine: LINKED })];
    const page = await open();
    expect(visible(page)).toContain("Private Bottle");
    server.account = account;
    server.onRead = async () => Response.json({}, { status: 503 });
    await add(page, "2016");
    expect(visible(page)).not.toContain("Private Bottle");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("asks somebody whose sign-in has ended to sign in, and to come back here", async () => {
    const page = await open(), gate = later(), links = (part: Element) => [...part.querySelectorAll("a")].filter((one) => one.textContent === "Sign in").map((one) => one.getAttribute("href"));
    const back = [`/login?next=${encodeURIComponent(`/pilot/wines?id=${WINE}`)}`];
    server.account = null;
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    await add(page, "2016");
    expect(links(form(page))).toEqual(back);
    await gate.release();
    expect(page.querySelector("details")).toBeNull();
    expect(links(page)).toEqual(back);
  });

  it("drops what was typed at once when the sign-in changes", async () => {
    const page = await open(), gate = later();
    await give(page, "2016");
    server.onRead = async (reply) => { await gate.wait; return reply(); };
    await sessionChanged();
    expect(page.querySelector("details")).toBeNull();
    await gate.release();
    expect(field(page, "year").value).toBe("");
  });
});
