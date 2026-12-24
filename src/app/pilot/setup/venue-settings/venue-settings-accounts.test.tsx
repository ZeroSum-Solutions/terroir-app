import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const nav = await vi.hoisted(async () => (await import("./venue-settings-test-helpers")).nav);
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/setup/venue", useRouter: () => ({ replace: nav.replace }), useSearchParams: () => new URLSearchParams(nav.query) }));
vi.mock("@/domains/pilot/venue-settings/time-zones", async (original) => ({ ...await original<typeof import("@/domains/pilot/venue-settings/time-zones")>(), deviceTimeZone: () => nav.device }));

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { installHooks, alert, choose, commit, field, find, id, later, mount, place, press, put, refusal, returnToTab, room, s, saveCurrency, visible } from "./venue-settings-test-helpers";

installHooks();

describe("someone else signs in between the page's reads", () => {
  it("never shows one account's venues beside another's settings", async () => {
    put({ currency: "GBP" }, 3);
    const answered: string[] = [];
    s.onList = (list) => {
      const answer = list();
      answered.push(s.account);
      if (answered.length === 1) { s.account = id(s.people + 1); s.contexts = [place(3, "Terrace"), place(2, "Shared room")]; }
      return answer;
    };
    const page = await mount();
    expect(answered).toEqual([id(s.people), id(s.people + 1)]);
    expect(page.textContent).not.toContain("Dining room");
    expect(page.textContent).toContain("Terrace");
  });

  it.each(["when the page opens", "on a return to the tab"])("never keeps another account's venues when the first one is back for the settings, %s", async (when) => {
    nav.query = `businessId=${id(1)}&venueId=${id(2)}`;
    const mine = s.account, listed: string[] = [];
    const swap: typeof s.onRead = (list) => {
      listed.push(s.account);
      if (listed.length > 1) return list();
      s.contexts = [place(2, "Dining room"), place(3, "Private cellar")]; s.account = id(s.people + 1);
      const answer = list();
      s.contexts = [place(2, "Dining room")]; s.account = mine;
      return answer;
    };
    if (when === "when the page opens") s.onList = swap;
    const page = await mount();
    if (when !== "when the page opens") { s.onList = swap; await returnToTab("visibility"); }
    expect(listed).toEqual([mine, mine]);
    expect(page.querySelector("h2")?.textContent).toBe("Dining room");
    expect(page.textContent).not.toContain("Private cellar");
  });

  it("opens the new account's own venue when it may not see the one that was listed", async () => {
    put({ currency: "GBP" }, 3);
    s.onRead = (read) => {
      if (s.account === id(s.people + 1)) return read();
      s.account = id(s.people + 1); s.contexts = [place(3, "Terrace")];
      return refusal("VENUE_SETTINGS_DENIED", "You don't have access to this venue's settings.", 403);
    };
    const page = await mount();
    expect(page.querySelector("h2")?.textContent).toBe("Terrace");
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it("says a refusal as it is when the same account is still signed in, after one more look", async () => {
    s.onList = vi.fn((list: () => Response) => list());
    s.onRead = () => refusal("VENUE_SETTINGS_DENIED", "You don't have access to this venue's settings.", 403);
    expect(alert(await mount())).toContain("You don't have access");
    expect(s.onList).toHaveBeenCalledTimes(2);
  });

  it("hides the earlier account's settings at once, before the new one's arrive, and for good when they don't", async () => {
    put({ currency: "EUR" });
    const page = await mount(), slow = later<Response>();
    s.account = id(s.people + 1);
    s.onRead = () => slow.promise;
    await returnToTab("visibility");
    expect(page.querySelector("select")).toBeNull();
    await slow.open(refusal("SETUP_BUSY", "Busy.", 503));
    expect(page.querySelector("select")).toBeNull();
    expect(alert(page)).toContain("Busy.");
  });

  it("closes the earlier account's form as soon as the settings name another one, also when nothing answers after that", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    s.onRead = (read) => { s.account = id(s.people + 1); s.readFails = true; return read(); };
    await returnToTab("visibility");
    expect(page.querySelector("select, h2")).toBeNull();
    expect(alert(page)).not.toContain("Anything you typed");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });

  it("saves nothing as another account, and takes the first one's choices off the screen", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    s.account = id(s.people + 1);
    s.readFails = true;
    await press(page, "Save these settings");
    expect(s.saves[0].accountId).toBe(id(s.people));
    expect(room().settingsVersion).toBe(0);
    expect(alert(page)).toContain("Someone else is signed in on this device now, so nothing was saved.");
    expect(page.querySelector("select, dd")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });

  it("drops a save's answer when another account has the same venue open by then", async () => {
    const page = await mount(), answer = later<Response>();
    s.onSave = () => answer.promise;
    await saveCurrency(page, "EUR");
    const mine = commit(s.saves[0]);
    s.account = id(s.people + 1);
    await returnToTab("visibility");
    expect(field(page, "Currency").value).toBe("EUR");
    await answer.open(mine);
    expect(page.textContent).not.toContain("Saved.");
    expect(field(page, "Currency").disabled).toBe(false);
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });
});


describe("a save that is refused for who is asking", () => {
  const no = (code: number) => refusal(code === 401 ? "HTTP_401" : "SETUP_NOT_OWNER", code === 401 ? "Sign in again." : "Only an owner can.", code);

  it.each([401, 403])("takes the owner's page away at once on a %i, and gives it back only after a new read", async (code) => {
    put({ recordedCurrencies: ["EUR"] });
    const page = await mount();
    s.onSave = () => no(code);
    s.onRead = () => refusal("SETUP_BUSY", "Busy.", 503);
    await saveCurrency(page, "EUR");
    expect(alert(page)).toContain(code === 401 ? "Sign in again." : "Only an owner can.");
    for (const text of ["Try again", "Try again"]) {
      expect(visible(page).querySelector("select, dd, h2")).toBeNull();
      expect(visible(page).textContent).not.toMatch(/EUR|Euro/);
      await press(page, text);
    }
    expect(visible(page).querySelector("select, dd, h2")).toBeNull();
    s.onRead = (answer) => answer();
    await press(page, "Try again");
    expect(visible(page).querySelector("h2")?.textContent).toBe("Dining room");
    expect(field(page, "Currency").value).toBe("EUR");
  });

  it.each([401, 403, 409])("is not opened again after a %i by a read that was asked before it", async (code) => {
    const page = await mount(), answer = later<Response>(), slow = later<Response>(), old = { ...room(), accountId: s.account };
    s.onSave = () => answer.promise;
    await saveCurrency(page, "EUR");
    s.onRead = () => slow.promise;
    await returnToTab("visibility");
    await answer.open(code === 409 ? refusal("ACCOUNT_CHANGED", "Someone else is signed in.") : no(code));
    await slow.open(Response.json(old));
    expect(visible(page).querySelector("select, dd, h2")).toBeNull();
    expect(alert(page)).toContain({ 401: "Sign in again.", 403: "Only an owner can.", 409: "Someone else is signed in." }[code]);
  });
});


describe("moving between venues and accounts", () => {
  it("asks which venue when there are several, and keeps unsaved choices from being left behind", async () => {
    s.contexts = [place(2, "Dining room"), place(3, "Terrace")];
    let page = await mount();
    expect(field(page, "Venue").value).toBe("");
    expect(page.querySelectorAll("select")).toHaveLength(1);
    nav.query = `businessId=${id(1)}&venueId=${id(2)}`;
    page = await mount();
    await choose(page, "Currency", "EUR");
    await choose(page, "Venue", id(3));
    expect(nav.replace).not.toHaveBeenCalled();
    expect(page.textContent).toContain("Save or undo it, then switch venues.");
    // Choosing what was there before is no longer unfinished work.
    await choose(page, "Currency", "");
    expect(page.textContent).not.toContain("switch venues");
    expect(find(page, "Undo my changes")).toBeUndefined();
    await choose(page, "Venue", id(3));
    expect(nav.replace).toHaveBeenCalledWith(`/pilot/setup/venue?businessId=${id(1)}&venueId=${id(3)}`);
  });

  it("shows only the chosen venue after a switch, even when the earlier one answers late", async () => {
    s.contexts = [place(2, "Dining room"), place(3, "Terrace")];
    put({ currency: "EUR", settingsVersion: 1 });
    put({ currency: "GBP", settingsVersion: 1 }, 3);
    nav.query = `businessId=${id(1)}&venueId=${id(2)}`;
    const page = await mount(), slow = later<Response>(), old = { ...room(), accountId: s.account };
    s.onRead = () => slow.promise;
    await returnToTab("visibility");
    s.onRead = (answer) => answer();
    nav.query = `businessId=${id(1)}&venueId=${id(3)}`;
    await page.again();
    expect(field(page, "Currency").value).toBe("GBP");
    await slow.open(Response.json(old));
    expect(field(page, "Currency").value).toBe("GBP");
    await saveCurrency(page, "USD");
    expect(s.saves[0]).toMatchObject({ venueId: id(3), expectedVersion: 1 });
  });

  it.each([{ venueId: id(3) }, { businessId: id(7) }])("shows no settings when the answer is for %j", async (change) => {
    put({ ...change, currency: "JPY" });
    const page = await mount();
    expect(alert(page)).toContain("can't read");
    expect(page.querySelector("select")).toBeNull();
  });

  it("drops the choices when the account changes", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    await returnToTab();
    expect(field(page, "Currency").value).toBe("");
  });
});
