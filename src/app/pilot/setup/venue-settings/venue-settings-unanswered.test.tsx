import { act, createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const nav = await vi.hoisted(async () => (await import("./venue-settings-test-helpers")).nav);
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/setup/venue", useRouter: () => ({ replace: nav.replace }), useSearchParams: () => new URLSearchParams(nav.query) }));
vi.mock("@/domains/pilot/venue-settings/time-zones", async (original) => ({ ...await original<typeof import("@/domains/pilot/venue-settings/time-zones")>(), deviceTimeZone: () => nav.device }));

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { installHooks, type Body, CHECK, UNKNOWN, UNSURE, alert, choose, closing, commit, field, find, id, later, mount, out, place, press, put, refusal, returnToTab, room, s, saveCurrency, settle, shown, status, visible } from "./venue-settings-test-helpers";

installHooks();

describe("a save with no answer", () => {
  const lost: [string, (body: Body) => Response][] = [
    ["a busy server", () => refusal("SETUP_BUSY", "Busy.", 503)],
    ["no connection", () => { throw new TypeError("offline"); }],
    ["a save that went through and whose answer was lost", (body) => { commit(body); throw new TypeError("offline"); }],
    ["an answer the page can't read", (body) => { commit(body); return Response.json({ ok: true }); }],
    ["a success for another venue", (body) => Response.json({ ...receipt(body), venueId: id(3) })],
    ["a success for other values", (body) => Response.json({ ...receipt(body), currency: "USD" })],
    ["a success that says nothing changed", (body) => Response.json({ ...receipt(body), settingsVersion: body.expectedVersion, outcome: "unchanged" })],
    ["a success at an impossible version", (body) => Response.json({ ...receipt(body), settingsVersion: 9 })],
  ];
  const receipt = (body: Body) => ({ version: 1, kind: "venue_settings", businessId: body.businessId, venueId: body.venueId, settingsVersion: body.expectedVersion + 1, ...body.settings, outcome: "saved", replayed: false });

  it.each(lost)("after %s, never says Saved, keeps the choices, and leaves nothing in this tab", async (_name, network) => {
    const page = await mount();
    s.onSave = network;
    await saveCurrency(page, "EUR");
    expect(page.textContent).not.toContain("Saved.");
    expect(field(page, "Currency").value).toBe("EUR");
    expect(field(page, "Currency").disabled).toBe(false);
    if (room().settingsVersion === 1) {
      expect(alert(page)).toBe(UNSURE);
      expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    } else {
      expect(alert(page)).toContain(UNKNOWN);
      expect(alert(page)).toContain("it may still go through");
      // The same version is stored, so the same choices can be saved again: as a new save from that version.
      s.onSave = commit;
      await press(page, "Check changes");
      await press(page, "Save these settings");
      expect(s.saves[1]).toEqual({ ...s.saves[0], requestKey: expect.any(String) });
      expect(s.saves[1].requestKey).not.toBe(s.saves[0].requestKey);
      expect(status(page)).toBe("Saved.");
    }
    expect(sessionStorage).toHaveLength(0);
  });

  it("lets an owner correct a choice they did not want, and only one of the two saves is made", async () => {
    put({ settingsVersion: 1, timeZone: "Europe/Paris" });
    const page = await mount();
    s.onSave = lost[1][1];
    await choose(page, "Time zone", "Europe/Rome");
    await press(page, "Check changes");
    await press(page, "Save these settings");
    await choose(page, "Time zone", "Europe/Lisbon");
    expect(alert(page)).toContain(UNKNOWN);
    await press(page, "Check changes");
    expect(alert(page)).toContain(UNKNOWN);
    // The first save arrives late, just before the second.
    s.onSave = (body) => { commit(s.saves[0]); return commit(body); };
    await press(page, "Save these settings");
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)).toEqual(["Rome, Europe", "Not set"]);
    expect(field(page, "Time zone").value).toBe("Europe/Lisbon");
    s.onSave = commit;
    await press(page, "Check changes");
    await press(page, "Save these settings");
    expect(room()).toMatchObject({ settingsVersion: 3, timeZone: "Europe/Lisbon" });
    expect(status(page)).toBe("Saved.");
  });

  it.each([["the same choice", "EUR"], ["another choice", "GBP"]])("never says nothing was saved when the first save arrives just before a second with %s", async (_name, second) => {
    const page = await mount();
    s.onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    s.onSave = (body) => { commit(s.saves[0]); return commit(body); };
    await saveCurrency(page, second);
    expect(page.textContent).not.toContain("Nothing you entered was saved.");
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
    expect(alert(page)).toBe(UNSURE);
  });

  it("still says the first save may arrive when a second one is refused for another reason", async () => {
    const page = await mount();
    s.onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    s.onSave = () => refusal("VENUE_CURRENCY_IN_USE", "The currency can't change.");
    await saveCurrency(page, "GBP");
    expect(alert(page)).toBe("The currency can't change. We also don’t know if your earlier save was made. It may still go through.");
    commit(s.saves[0]);
    await press(page, CHECK);
    expect(alert(page)).toBe(UNSURE);
  });

  it("says what became of it as soon as any read shows a newer version", async () => {
    const page = await mount();
    s.onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    commit(s.saves[0]);
    await returnToTab("visibility");
    expect(alert(page)).toBe(UNSURE);
    await saveCurrency(page, "GBP");
    put({ settingsVersion: 5, currency: "USD" });
    await press(page, CHECK);
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)).toEqual(["Not set", "US dollar (USD)"]);
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it.each([["one of two choices", "Europe/Paris"], ["the only choice", ""]])("keeps %s as undone when the save that made it arrives after all", async (_name, zone) => {
    const page = await mount();
    s.onSave = lost[1][1];
    if (zone) await choose(page, "Time zone", zone);
    await saveCurrency(page, "EUR");
    await choose(page, "Currency", "");
    commit(s.saves[0]);
    await returnToTab("visibility");
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)[1]).toBe("Euro (EUR)");
    expect(field(page, "Time zone").value).toBe(zone);
    expect(field(page, "Currency").value).toBe("");
    await press(page, "Check changes");
    expect(shown(page)).toEqual(["Euro (EUR) becomes Not set"]);
  });

  it("does not call a choice saved that was never sent, when someone else saves the same", async () => {
    const page = await mount();
    s.onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    await choose(page, "Currency", "GBP");
    put({ settingsVersion: 1, timeZone: "Europe/Rome", currency: "GBP" });
    await returnToTab("visibility");
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)).toEqual(["Rome, Europe", "British pound (GBP)"]);
  });

  it.each([["the same", "EUR"], ["other", "GBP"]])("shows the newest settings each time they change again, with %s choices", async (_name, choice) => {
    const page = await mount();
    s.onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    await choose(page, "Currency", choice);
    commit(s.saves[0]);
    await returnToTab("visibility");
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
    put({ settingsVersion: 2, timeZone: "Europe/Rome", currency: "USD" });
    await returnToTab("visibility");
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)).toEqual(["Rome, Europe", "US dollar (USD)"]);
    expect(field(page, "Time zone").value).toBe("Europe/Rome");
    s.onSave = commit;
    await saveCurrency(page, "GBP");
    expect(s.saves[1]).toMatchObject({ expectedVersion: 2, settings: { timeZone: "Europe/Rome", currency: "GBP" } });
    expect(status(page)).toBe("Saved.");
  });

  it.each([["changed", (page: Element) => choose(page, "Currency", "USD")], ["undone", (page: Element) => press(page, "Undo my changes")]])("drops the words of a refusal once the choices are %s, and keeps the doubt", async (_name, change) => {
    const page = await mount();
    s.onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    s.onSave = () => refusal("VENUE_CURRENCY_IN_USE", "The currency can't change.");
    await saveCurrency(page, "GBP");
    expect(alert(page)).toContain("The currency can't change.");
    await change(page);
    expect(alert(page)).not.toContain("The currency can't change.");
    expect(alert(page)).toContain(UNKNOWN);
  });

  it("does not say nothing was saved while an earlier save is in doubt and nothing can be read", async () => {
    const page = await mount();
    s.onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    s.onSave = (body) => { commit(s.saves[0]); s.readFails = true; return commit(body); };
    await saveCurrency(page, "GBP");
    expect(alert(page)).toBe(`${UNKNOWN}, and we can’t show what is saved now.`);
  });

  it("says when what is stored can't be read either, and looks again on request", async () => {
    const page = await mount();
    s.onSave = (body) => { s.readFails = true; return lost[2][1](body); };
    await saveCurrency(page, "EUR");
    expect(alert(page)).toBe(`${UNKNOWN}, and we can’t show what is saved now.`);
    s.readFails = false;
    await press(page, CHECK);
    expect(alert(page)).toBe(UNSURE);
  });

  it("can always be let go: undoing the choices frees the page, and still says the save may arrive", async () => {
    const page = await mount();
    s.onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await press(page, "Undo my changes");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    expect(requestWorkspaceNavigation("sign-out")).toBe(true);
    expect(closing()).toBe(true);
    expect(alert(page)).toContain("it may still go through");
    commit(s.saves[0]);
    await returnToTab("visibility");
    expect(field(page, "Currency").value).toBe("EUR");
    // The choices were given up, so it does not call them saved.
    expect(alert(page)).toBe(UNSURE);
  });

  it("stops waiting for a save that never answers", async () => {
    const stop = new AbortController(), limit = vi.spyOn(AbortSignal, "timeout").mockReturnValue(stop.signal);
    const page = await mount();
    s.onSave = (_body, signal) => new Promise((_done, fail) => signal?.addEventListener("abort", () => fail(signal.reason)));
    await saveCurrency(page, "EUR");
    expect(find(page, "Save these settings")).toBeTruthy();
    expect(limit).toHaveBeenCalledTimes(1);
    await act(async () => stop.abort(new DOMException("too long", "TimeoutError")));
    await settle();
    expect(alert(page)).toContain(UNKNOWN);
    expect(field(page, "Currency").disabled).toBe(false);
    await press(page, "Undo my changes");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });

  it("asks for a sign-in when the session ended, and never says it was saved", async () => {
    const page = await mount();
    const ended = () => refusal("HTTP_401", "Your session changed. Sign in again.", 401);
    s.onSave = (body) => { commit(body); s.onRead = ended; return ended(); };
    await saveCurrency(page, "EUR");
    expect(alert(page)).toContain("Your session changed. Sign in again.");
    expect(page.textContent).not.toContain("Saved.");
    await press(page, "Try again");
    expect(page.textContent).toContain("Sign in to see venue settings.");
    expect(page.querySelector("select")).toBeNull();
    s.onRead = (answer) => answer();
    await returnToTab();
    expect(field(page, "Currency").value).toBe("EUR");
  });

  it("shows the settings to read only when the person is no longer an owner, and to change when they are again", async () => {
    const page = await mount();
    put({ canEdit: false, recordedCurrencies: null });
    s.onSave = () => refusal("SETUP_NOT_OWNER", "Only the restaurant's owner can change these settings.", 403);
    await saveCurrency(page, "EUR");
    await press(page, "Try again");
    expect(shown(page)).toEqual(["Not set", "Not set"]);
    expect(page.querySelector("select, button")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    put({ canEdit: true, recordedCurrencies: [] });
    s.onSave = commit;
    await returnToTab("visibility");
    await saveCurrency(page, "GBP");
    expect(status(page)).toBe("Saved.");
  });

  it.each(["a read", "a refused save"])("still says the first save may arrive after %s showed that the person was staff for a while", async (how) => {
    const page = await mount();
    s.onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    put({ canEdit: false, recordedCurrencies: null });
    s.onSave = () => refusal("SETUP_NOT_OWNER", "Only an owner can.", 403);
    if (how === "a refused save") await saveCurrency(page, "GBP");
    await returnToTab("visibility");
    expect(page.querySelector("select, button, [role=alert]")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    put({ canEdit: true, recordedCurrencies: [] });
    await returnToTab("visibility");
    expect(alert(page)).toContain("it may still go through");
    expect(alert(page)).not.toContain("Only an owner can.");
    commit(s.saves[0]);
    await returnToTab("visibility");
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
  });

  it("removes a save that an earlier version of this page kept in the tab", async () => {
    sessionStorage.setItem(`terroir:pilot-setup:${s.account}:pending:venue-settings:${id(2)}`, "{}");
    sessionStorage.setItem(`terroir:pilot-setup:${s.account}:draft:places`, "Bar");
    await mount();
    expect(Object.keys({ ...sessionStorage })).toEqual([`terroir:pilot-setup:${s.account}:draft:places`]);
  });
});


describe("a return to the tab", () => {
  const several = () => { s.contexts = [place(2, "Dining room"), place(3, "Terrace")]; };

  it("hides the page the moment someone comes back, before the check answers, and gives the choices and focus back", async () => {
    several();
    nav.query = `businessId=${id(1)}&venueId=${id(2)}`;
    const page = await mount(), slow = later<void>();
    await choose(page, "Currency", "EUR");
    const chosen = field(page, "Currency");
    chosen.focus();
    s.onRead = async (answer) => { await slow.promise; return answer(); };
    let atOnce = false;
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); atOnce = out(chosen); });
    expect(atOnce).toBe(true);
    await settle();
    expect(status(page)).toBe("Checking your account…");
    expect(visible(page).textContent).not.toMatch(/Dining room|Terrace|EUR/);
    chosen.blur(); // a browser takes the focus off what it hides
    await slow.open();
    expect(visible(page).textContent).toContain("Dining room");
    expect(field(page, "Currency")).toBe(chosen);
    expect(chosen.value).toBe("EUR");
    expect(document.activeElement).toBe(chosen);
  });

  it.each([
    ["the venues", "gets no answer", () => { s.readFails = true; }],
    ["the settings", "are busy", () => { s.onRead = () => refusal("SETUP_BUSY", "Busy.", 503); }],
  ])("keeps the page hidden when %s %s, and tries again when asked", async (_what, _how, broken) => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    const chosen = field(page, "Currency");
    broken();
    for (const again of [() => returnToTab("visibility"), () => press(page, "Try again")]) {
      await again();
      expect(out(chosen)).toBe(true);
      expect(visible(page).textContent).not.toContain("Dining room");
      expect(alert(page)).toContain("Anything you typed is still here.");
    }
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    s.readFails = false;
    s.onRead = (answer) => answer();
    await press(page, "Try again");
    expect(field(page, "Currency")).toBe(chosen);
    expect(out(chosen)).toBe(false);
    expect(chosen.value).toBe("EUR");
    // The tab refused above is still refused, and the page says why, in place of the check's own words.
    expect(alert(page)).toContain("aren’t saved");
    expect(alert(page)).not.toContain("Anything you typed");
    expect(page.contains(document.activeElement)).toBe(true);
  });

  it("lets someone clear their choices and leave when the check fails, but never while a save is being sent", async () => {
    const page = await mount(), answer = later<Response>();
    await choose(page, "Currency", "EUR");
    s.readFails = true;
    await returnToTab("visibility");
    await press(page, "Clear what I typed");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    expect(closing()).toBe(true);
    s.readFails = false;
    await press(page, "Try again");
    expect(field(page, "Currency").value).toBe("");
    s.onSave = () => answer.promise;
    await saveCurrency(page, "GBP");
    s.readFails = true;
    await returnToTab("visibility");
    await press(page, "Clear what I typed");
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await answer.open(commit(s.saves[0]));
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    expect(visible(page).textContent).not.toContain("Dining room");
    s.readFails = false;
    await press(page, "Try again");
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it("gives the page the focus when a save was answered meanwhile and its button is gone", async () => {
    const page = await mount(), answer = later<Response>(), slow = later<void>();
    s.onSave = () => answer.promise;
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    find(page, "Save these settings")!.focus();
    await press(page, "Save these settings");
    s.onRead = async (read) => { await slow.promise; return read(); };
    await returnToTab("visibility");
    (document.activeElement as HTMLElement).blur();
    await answer.open(commit(s.saves[0]));
    (document.activeElement as HTMLElement).blur(); // a browser can't put the focus on something hidden
    await slow.open();
    expect(status(page)).toBe("Saved.");
    expect(document.activeElement).not.toBe(document.body);
    expect(page.contains(document.activeElement)).toBe(true);
  });

  it("hides the list of venues too, and has nothing to clear there", async () => {
    several();
    const page = await mount();
    expect(visible(page).textContent).toContain("Terrace");
    s.readFails = true;
    await returnToTab("visibility");
    expect(visible(page).textContent).not.toMatch(/Dining room|Terrace/);
    expect(find(page, "Clear what I typed")).toBeUndefined();
    s.readFails = false;
    await press(page, "Try again");
    expect(visible(page).textContent).toContain("Terrace");
  });

  it("shows nothing of the earlier account when the check fails and then names another", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    s.readFails = true;
    await returnToTab("visibility");
    s.readFails = false;
    s.account = id(s.people + 1);
    s.contexts = [place(3, "Terrace")];
    await press(page, "Try again");
    expect(page.querySelector("h2")?.textContent).toBe("Terrace");
    expect(page.textContent).not.toContain("Dining room");
    expect(field(page, "Currency").value).toBe("");
  });

  it("asks for a sign-in when the session has ended", async () => {
    const page = await mount();
    s.onList = () => refusal("HTTP_401", "Sign in again to continue.", 401);
    await returnToTab("visibility");
    expect(page.textContent).toContain("Sign in to see venue settings.");
    expect(page.querySelector("select")).toBeNull();
  });
});

it("tries again when asked after a page that could not be opened", async () => {
  s.readFails = true;
  const page = await mount();
  expect(alert(page)).toBeTruthy();
  s.readFails = false;
  await press(page, "Try again");
  expect(page.querySelector("h2")?.textContent).toBe("Dining room");
});
