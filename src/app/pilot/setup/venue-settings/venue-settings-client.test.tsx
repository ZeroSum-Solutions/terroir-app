import { act, createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const nav = await vi.hoisted(async () => (await import("./venue-settings-test-helpers")).nav);
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/setup/venue", useRouter: () => ({ replace: nav.replace }), useSearchParams: () => new URLSearchParams(nav.query) }));
vi.mock("@/domains/pilot/venue-settings/time-zones", async (original) => ({ ...await original<typeof import("@/domains/pilot/venue-settings/time-zones")>(), deviceTimeZone: () => nav.device }));

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { installHooks, room, CHECK, alert, at, choose, closing, commit, field, find, id, later, mount, place, press, put, refusal, returnToTab, s, saveCurrency, shown, status, visible } from "./venue-settings-test-helpers";

installHooks();

describe("reading and saving", () => {
  it("shows staff what is not set, in words, with nothing to change", async () => {
    put({ canEdit: false, recordedCurrencies: null });
    const page = await mount();
    expect(shown(page)).toEqual(["Not set", "Not set"]);
    expect(page.textContent).toContain("Only the restaurant’s owner can change these.");
    expect(page.querySelector("select, button")).toBeNull();
  });

  it("saves only after the owner checks each change, and says when it is saved", async () => {
    const page = await mount();
    expect(field(page, "Currency").value).toBe("");
    expect(find(page, "Check changes")!.disabled).toBe(true);
    await choose(page, "Time zone", "Europe/Paris");
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    expect(s.saves).toHaveLength(0);
    expect(shown(page)).toEqual(["Not set becomes Paris, Europe", "Not set becomes Euro (EUR)"]);
    expect(document.activeElement?.textContent).toContain("Check the changes");
    await press(page, "Save these settings");
    expect(s.saves).toEqual([{ accountId: s.account, requestKey: expect.any(String), businessId: id(1), venueId: id(2), expectedVersion: 0, settings: { timeZone: "Europe/Paris", dayStartHour: null, currency: "EUR" } }]);
    expect(status(page)).toBe("Saved.");
    expect(field(page, "Time zone").value).toBe("Europe/Paris");
    expect(find(page, "Check changes")!.disabled).toBe(true);
    expect(sessionStorage).toHaveLength(0);
  });

  it("does not offer the business-day hour while nothing uses it, and keeps the one stored", async () => {
    put({ dayStartHour: 6, settingsVersion: 1 });
    const page = await mount();
    expect(page.textContent).not.toMatch(/business day|6:00|06:00/i);
    await saveCurrency(page, "EUR");
    expect(s.saves[0].settings).toEqual({ timeZone: null, dayStartHour: 6, currency: "EUR" });
  });

  it("sends one save for two quick presses", async () => {
    const page = await mount(), answer = later<Response>();
    s.onSave = () => answer.promise;
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    await act(async () => { const save = find(page, "Save these settings")!; save.click(); save.click(); });
    expect(s.saves).toHaveLength(1);
    await answer.open(commit(s.saves[0]));
    expect(status(page)).toBe("Saved.");
  });

  it("only suggests the device's time zone: a person takes it, then checks and saves", async () => {
    let page = await mount();
    expect(page.textContent).toContain("This device is set to Lisbon, Europe. Is the venue there too?");
    expect(field(page, "Time zone").value).toBe("");
    await press(page, "Use Lisbon, Europe");
    expect(field(page, "Time zone").value).toBe("Europe/Lisbon");
    expect(s.saves).toHaveLength(0);
    await press(page, "Check changes");
    expect(shown(page)).toEqual(["Not set becomes Lisbon, Europe"]);
    await press(page, "Save these settings");
    expect(s.saves[0].settings).toEqual({ timeZone: "Europe/Lisbon", dayStartHour: null, currency: null });
    put({ timeZone: null });
    nav.device = null;
    page = await mount();
    expect(page.textContent).not.toContain("This device is set to");
  });
});


describe("a save that changed underneath", () => {
  it("shows what is stored now when the save is stale, keeps the choices, and saves from the new version", async () => {
    const page = await mount();
    await choose(page, "Currency", "GBP");
    await press(page, "Check changes");
    put({ settingsVersion: 4, timeZone: "Europe/Rome", currency: "EUR", updatedAt: at });
    await press(page, "Save these settings");
    expect(alert(page)).toContain("Nothing you entered was saved.");
    expect(shown(page)).toEqual(["Rome, Europe", "Euro (EUR)"]);
    // The other person's zone stays; only this person's own choice is up for another check.
    expect(field(page, "Time zone").value).toBe("Europe/Rome");
    expect(field(page, "Currency").value).toBe("GBP");
    await press(page, "Check changes");
    expect(shown(page)).toEqual(["Euro (EUR) becomes British pound (GBP)"]);
    await press(page, "Save these settings");
    expect(s.saves[1]).toMatchObject({ expectedVersion: 4, settings: { timeZone: "Europe/Rome", currency: "GBP" } });
    expect(s.saves[1].requestKey).not.toBe(s.saves[0].requestKey);
    expect(status(page)).toBe("Saved.");
  });

  it.each<[string, object]>([["another venue", { venueId: id(3) }], ["another business", { businessId: id(7) }]])("never shows the settings of %s after a refusal, and reads again on request", async (_name, change) => {
    const page = await mount();
    await choose(page, "Currency", "GBP");
    await press(page, "Check changes");
    put({ settingsVersion: 4, currency: "EUR" });
    s.onRead = () => Response.json({ ...room(), accountId: s.account, currency: "JPY", ...change });
    await press(page, "Save these settings");
    expect(shown(page)).toEqual([]);
    expect(alert(page)).toBe("These settings changed after you opened them. Nothing you entered was saved. We can’t show what is saved now.");
    expect(field(page, "Currency").value).toBe("GBP");
    s.onRead = (answer) => answer();
    await press(page, CHECK);
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it("lets go of the page when the choices are undone, however often the read after a refusal fails", async () => {
    const page = await mount();
    await choose(page, "Currency", "GBP");
    await press(page, "Check changes");
    put({ settingsVersion: 4, currency: "EUR" });
    s.readFails = true;
    await press(page, "Save these settings");
    await press(page, CHECK);
    await press(page, CHECK);
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await press(page, "Undo my changes");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    expect(closing()).toBe(true);
  });

  it("does not let an older read undo what a newer answer showed", async () => {
    const page = await mount(), slow = later<Response>();
    // The read that follows the first save is slow, and a second save is made meanwhile.
    s.onRead = () => slow.promise;
    await saveCurrency(page, "EUR");
    const old = { ...room(), accountId: s.account };
    s.onRead = (answer) => answer();
    await press(page, CHECK);
    await saveCurrency(page, "GBP");
    await slow.open(Response.json(old));
    expect(field(page, "Currency").value).toBe("GBP");
    await saveCurrency(page, "USD");
    expect(s.saves[2].expectedVersion).toBe(2);
  });

  it("takes a newer version from a read that was asked for earlier", async () => {
    const page = await mount(), slow = later<Response>(), fast = { ...room(), accountId: s.account };
    s.onRead = () => slow.promise;
    await saveCurrency(page, "EUR");
    s.onRead = () => Response.json({ ...fast, settingsVersion: 1, currency: "EUR" });
    await returnToTab("visibility");
    await slow.open(Response.json({ ...fast, settingsVersion: 3, currency: "GBP" }));
    expect(field(page, "Currency").value).toBe("GBP");
  });
});

it("says a save was refused, and shows what is saved, when someone else saved the same choices first", async () => {
  const page = await mount();
  put({ settingsVersion: 1, currency: "GBP" });
  await saveCurrency(page, "GBP");
  expect(alert(page)).toBe("These settings changed after you opened them. Nothing you entered was saved.");
  expect(shown(page)).toEqual(["Not set", "British pound (GBP)"]);
  expect(requestWorkspaceNavigation("/pilot")).toBe(true);
});


describe("a save answered after a newer read", () => {
  it("keeps showing the newer settings", async () => {
    const page = await mount(), answer = later<Response>();
    s.onSave = () => answer.promise;
    await saveCurrency(page, "EUR");
    const mine = commit(s.saves[0]);
    put({ settingsVersion: 2, currency: "GBP" });
    await returnToTab("visibility");
    s.readFails = true;
    await answer.open(mine);
    expect(field(page, "Currency").value).toBe("GBP");
    expect(status(page)).toBe("Your earlier save went through, and the settings have changed since. This is what is saved now.");
  });

  it("says it is saved, and shows no settings until they are read again", async () => {
    put({ recordedCurrencies: ["EUR"] });
    const page = await mount();
    s.onRead = () => refusal("SETUP_BUSY", "Busy.", 503);
    await saveCurrency(page, "EUR");
    expect(status(page)).toBe("Saved.");
    expect(page.querySelector("select, dd")).toBeNull();
    expect(page.textContent).not.toMatch(/EUR|Euro/);
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    s.onRead = (answer) => answer();
    await press(page, CHECK);
    expect(status(page)).toBe("Saved.");
    expect(field(page, "Currency").value).toBe("EUR");
  });

  it.each([["and the read after it fails", 503], ["and the read after it agrees", 200]])("never gives back the owner's page to someone who is staff by then, %s", async (_name, code) => {
    put({ recordedCurrencies: ["USD", "EUR"] });
    const page = await mount(), answer = later<Response>(), check = later<Response>();
    s.onSave = () => answer.promise;
    await saveCurrency(page, "EUR");
    const mine = commit(s.saves[0]);
    put({ canEdit: false, recordedCurrencies: null });
    s.onRead = () => check.promise;
    await returnToTab("visibility");
    const staff = { ...room(), accountId: s.account };
    s.onRead = (read) => code === 200 ? read() : refusal("SETUP_BUSY", "Busy.", 503);
    await answer.open(mine);
    await check.open(Response.json(staff));
    expect(visible(page).querySelector("select, button")).toBeNull();
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
    expect(page.textContent).not.toContain("USD");
  });

  it("stops saying Saved once a later read shows someone else's change", async () => {
    const page = await mount();
    await saveCurrency(page, "EUR");
    expect(status(page)).toBe("Saved.");
    put({ settingsVersion: 2, currency: "GBP" });
    await returnToTab("visibility");
    expect(field(page, "Currency").value).toBe("GBP");
    expect(status(page)).toBe("Your earlier save went through, and the settings have changed since. This is what is saved now.");
  });
});


describe("the only venue changes under the same address", () => {
  it("shows the new venue's own settings, also when its version is lower", async () => {
    put({ currency: "EUR", settingsVersion: 4 });
    put({ currency: "GBP", settingsVersion: 1 }, 3);
    const page = await mount();
    expect(field(page, "Currency").value).toBe("EUR");
    s.contexts = [place(3, "Terrace")];
    await returnToTab("visibility");
    expect(page.querySelector("h2")?.textContent).toBe("Terrace");
    expect(field(page, "Currency").value).toBe("GBP");
    await saveCurrency(page, "USD");
    expect(s.saves[0]).toMatchObject({ venueId: id(3), expectedVersion: 1 });
    expect(status(page)).toBe("Saved.");
  });

  it("is not undone by a save for the earlier venue that is answered meanwhile", async () => {
    put({ currency: "EUR", settingsVersion: 4 });
    put({ currency: "GBP", settingsVersion: 1 }, 3);
    const page = await mount(), answer = later<Response>(), slow = later<Response>();
    s.onSave = () => answer.promise;
    await saveCurrency(page, "USD");
    s.contexts = [place(3, "Terrace")];
    s.onRead = () => slow.promise;
    await returnToTab("visibility");
    s.onRead = (read) => read();
    await answer.open(commit(s.saves[0]));
    await slow.open(Response.json({ ...room(3), accountId: s.account }));
    expect(page.querySelector("h2")?.textContent).toBe("Terrace");
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it.each([403, 401])("is not taken away by a late %i about the earlier venue", async (code) => {
    put({ currency: "GBP", settingsVersion: 1 }, 3);
    const page = await mount(), slow = later<Response>();
    s.onRead = () => slow.promise;
    await saveCurrency(page, "USD");
    s.contexts = [place(3, "Terrace")];
    s.onRead = (read) => read();
    await returnToTab("visibility");
    await slow.open(refusal("VENUE_SETTINGS_DENIED", "You don't have access to this venue's settings.", code));
    expect(page.querySelector("h2")?.textContent).toBe("Terrace");
    expect(field(page, "Currency").value).toBe("GBP");
  });
});


describe("the currency already recorded", () => {
  it("says which currency is in use and does not offer another", async () => {
    put({ recordedCurrencies: ["USD"] });
    const page = await mount();
    expect(page.textContent).toContain("recorded in USD");
    expect([...field(page, "Currency").options].filter((option) => !option.disabled).map((option) => option.value)).toEqual(["", "USD"]);
  });

  it("says plainly that a wrong choice can be changed to the currency already recorded, and that nothing is converted", async () => {
    put({ currency: "USD", settingsVersion: 1, recordedCurrencies: ["EUR"] });
    const page = await mount();
    expect(page.textContent).toContain("Prices or costs here are recorded in EUR, but the venue is set to USD. You can change it to EUR to match. No amount is converted.");
    await saveCurrency(page, "EUR");
    expect(status(page)).toBe("Saved.");
  });

  it("explains a currency refused by the server, blocks sending it again, and lets the person undo it", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    s.onSave = () => { put({ recordedCurrencies: ["USD"] }); return refusal("VENUE_CURRENCY_IN_USE", "The currency can't change."); };
    await press(page, "Save these settings");
    expect(alert(page)).toBe("The currency can't change.");
    expect(field(page, "Currency").value).toBe("EUR");
    expect(find(page, "Check changes")!.disabled).toBe(true);
    expect(page.textContent).toContain("EUR can’t be chosen here.");
    await press(page, "Undo my changes");
    expect(field(page, "Currency").value).toBe("");
    expect(alert(page)).toBeUndefined();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    s.onSave = commit;
    await saveCurrency(page, "USD");
    expect(status(page)).toBe("Saved.");
  });
});
