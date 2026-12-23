import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ query: "", replace: vi.fn(), device: "Europe/Lisbon" as string | null }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/setup/venue", useRouter: () => ({ replace: nav.replace }), useSearchParams: () => new URLSearchParams(nav.query) }));
vi.mock("@/domains/pilot/venue-settings/time-zones", async (original) => ({ ...await original<typeof import("@/domains/pilot/venue-settings/time-zones")>(), deviceTimeZone: () => nav.device }));

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { VenueSettingsClient } from "./venue-settings-client";

type Body = { accountId: string; requestKey: string; businessId: string; venueId: string; expectedVersion: number; settings: Record<string, unknown> };
type Room = Record<string, unknown> & { settingsVersion: number };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const API = "/api/pilot/setup/venue-settings", capabilities = { receive: true, correct: true, service: true, count: true, collection: false };
const place = (n: number, venueName: string) => ({ kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(n), venueName, capabilities });
const at = "2026-12-22T18:42:00.000000Z", UNKNOWN = "We don’t know if this was saved", CHECK = "Check what is saved now", UNSURE = "We couldn’t confirm that save. Look at what is saved now.";
const refusal = (code: string, message: string, status = 409) => Response.json({ code, message }, { status });

let people = 90;
let contexts: unknown[], rooms: Map<string, Room>, account: string, readFails: boolean;
let receipts: Map<string, object>, saves: Body[];
const roots: Root[] = [];
/** What the network does to a save, and to a read, after the server has handled it. */
let onSave: (body: Body, signal?: AbortSignal | null) => Response | Promise<Response>, onRead: (answer: () => Response) => Response | Promise<Response>, onList: typeof onRead;

const room = (n = 2) => rooms.get(id(n))!;
const put = (change: object, n = 2) => rooms.set(id(n), { ...room(n), ...change });
/** The server's own rules: a key is answered once and then repeated, and a save names the version it was made from. */
function commit(body: Body): Response {
  if (body.accountId !== account) return refusal("ACCOUNT_CHANGED", "Someone else is signed in on this device now, so nothing was saved.");
  const earlier = receipts.get(body.requestKey);
  if (earlier) return Response.json({ ...earlier, replayed: true });
  const now = rooms.get(body.venueId)!;
  if (now.settingsVersion !== body.expectedVersion) return refusal("VENUE_SETTINGS_STALE", "These settings changed after you opened them. Nothing you entered was saved.");
  rooms.set(body.venueId, { ...now, ...body.settings, settingsVersion: now.settingsVersion + 1, updatedAt: at });
  const receipt = { version: 1, kind: "venue_settings", businessId: body.businessId, venueId: body.venueId, settingsVersion: now.settingsVersion + 1, ...body.settings, outcome: "saved", replayed: false };
  receipts.set(body.requestKey, receipt);
  return Response.json(receipt);
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  Object.assign(nav, { query: "", device: "Europe/Lisbon" });
  nav.replace.mockReset();
  contexts = [place(2, "Dining room")];
  account = id(people += 10);
  readFails = false;
  receipts = new Map();
  saves = [];
  rooms = new Map([2, 3].map((n) => [id(n), { version: 1, businessId: id(1), venueId: id(n), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: true, recordedCurrencies: [] }]));
  onSave = commit;
  onRead = onList = (answer) => answer();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { const body = JSON.parse(String(init.body)) as Body; saves.push(body); return onSave(body, init.signal); }
    if (readFails) throw new TypeError("offline");
    if (url === "/api/pilot/workspaces") return onList(() => Response.json({ accountId: account, contexts }));
    const venueId = new URL(url, "http://local.test").searchParams.get("venueId")!;
    return url.startsWith(`${API}?`) ? onRead(() => Response.json({ ...rooms.get(venueId), accountId: account })) : Response.json({}, { status: 500 });
  }));
});
const leave = async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; };
afterEach(async () => {
  await leave();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () => act(async () => { for (let turn = 0; turn < 4; turn += 1) await new Promise((done) => setTimeout(done, 0)); });
async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<VenueSettingsClient />));
  await settle();
  return Object.assign(container, { again: async () => { await act(async () => root.render(<VenueSettingsClient />)); await settle(); } });
}
const field = (page: Element, label: string) => [...page.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))!.querySelector("select")!;
const find = (page: Element, text: string) => [...page.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text));
const press = async (page: Element, text: string) => { await act(async () => find(page, text)!.click()); await settle(); };
const alert = (page: Element) => page.querySelector("[role=alert]")?.textContent;
const status = (page: Element) => page.querySelector("[role=status]")?.textContent;
/** What someone looking at the page can read: nothing inside a hidden part. */
const visible = (page: Element) => { const copy = page.cloneNode(true) as Element; copy.querySelectorAll("[hidden]").forEach((part) => part.remove()); return copy; };
const out = (part: Element) => part.closest("[hidden][inert]") !== null;
const shown = (page: Element) => [...page.querySelectorAll("dd")].map((item) => item.textContent);
const returnToTab = async (reason?: string) => {
  await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason } })); });
  await settle();
};
async function choose(page: Element, label: string, value: string) {
  await act(async () => { const select = field(page, label); select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
}
/** Chooses a currency and saves it, the way the network answers now. */
async function saveCurrency(page: Element, code: string) {
  await choose(page, "Currency", code);
  await press(page, "Check changes");
  await press(page, "Save these settings");
}
/** Whether the tab may close without the browser asking. */
const closing = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
function later<T>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((done) => { open = done; });
  return { promise, open: async (value: T) => { await act(async () => open(value)); await settle(); } };
}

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
    expect(saves).toHaveLength(0);
    expect(shown(page)).toEqual(["Not set becomes Paris, Europe", "Not set becomes Euro (EUR)"]);
    expect(document.activeElement?.textContent).toContain("Check the changes");
    await press(page, "Save these settings");
    expect(saves).toEqual([{ accountId: account, requestKey: expect.any(String), businessId: id(1), venueId: id(2), expectedVersion: 0, settings: { timeZone: "Europe/Paris", dayStartHour: null, currency: "EUR" } }]);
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
    expect(saves[0].settings).toEqual({ timeZone: null, dayStartHour: 6, currency: "EUR" });
  });

  it("sends one save for two quick presses", async () => {
    const page = await mount(), answer = later<Response>();
    onSave = () => answer.promise;
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    await act(async () => { const save = find(page, "Save these settings")!; save.click(); save.click(); });
    expect(saves).toHaveLength(1);
    await answer.open(commit(saves[0]));
    expect(status(page)).toBe("Saved.");
  });

  it("only suggests the device's time zone: a person takes it, then checks and saves", async () => {
    let page = await mount();
    expect(page.textContent).toContain("This device is set to Lisbon, Europe. Is the venue there too?");
    expect(field(page, "Time zone").value).toBe("");
    await press(page, "Use Lisbon, Europe");
    expect(field(page, "Time zone").value).toBe("Europe/Lisbon");
    expect(saves).toHaveLength(0);
    await press(page, "Check changes");
    expect(shown(page)).toEqual(["Not set becomes Lisbon, Europe"]);
    await press(page, "Save these settings");
    expect(saves[0].settings).toEqual({ timeZone: "Europe/Lisbon", dayStartHour: null, currency: null });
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
    expect(saves[1]).toMatchObject({ expectedVersion: 4, settings: { timeZone: "Europe/Rome", currency: "GBP" } });
    expect(saves[1].requestKey).not.toBe(saves[0].requestKey);
    expect(status(page)).toBe("Saved.");
  });

  it.each<[string, object]>([["another venue", { venueId: id(3) }], ["another business", { businessId: id(7) }]])("never shows the settings of %s after a refusal, and reads again on request", async (_name, change) => {
    const page = await mount();
    await choose(page, "Currency", "GBP");
    await press(page, "Check changes");
    put({ settingsVersion: 4, currency: "EUR" });
    onRead = () => Response.json({ ...room(), accountId: account, currency: "JPY", ...change });
    await press(page, "Save these settings");
    expect(shown(page)).toEqual([]);
    expect(alert(page)).toBe("These settings changed after you opened them. Nothing you entered was saved. We can’t show what is saved now.");
    expect(field(page, "Currency").value).toBe("GBP");
    onRead = (answer) => answer();
    await press(page, CHECK);
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it("lets go of the page when the choices are undone, however often the read after a refusal fails", async () => {
    const page = await mount();
    await choose(page, "Currency", "GBP");
    await press(page, "Check changes");
    put({ settingsVersion: 4, currency: "EUR" });
    readFails = true;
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
    onRead = () => slow.promise;
    await saveCurrency(page, "EUR");
    const old = { ...room(), accountId: account };
    onRead = (answer) => answer();
    await press(page, CHECK);
    await saveCurrency(page, "GBP");
    await slow.open(Response.json(old));
    expect(field(page, "Currency").value).toBe("GBP");
    await saveCurrency(page, "USD");
    expect(saves[2].expectedVersion).toBe(2);
  });

  it("takes a newer version from a read that was asked for earlier", async () => {
    const page = await mount(), slow = later<Response>(), fast = { ...room(), accountId: account };
    onRead = () => slow.promise;
    await saveCurrency(page, "EUR");
    onRead = () => Response.json({ ...fast, settingsVersion: 1, currency: "EUR" });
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
    onSave = () => answer.promise;
    await saveCurrency(page, "EUR");
    const mine = commit(saves[0]);
    put({ settingsVersion: 2, currency: "GBP" });
    await returnToTab("visibility");
    readFails = true;
    await answer.open(mine);
    expect(field(page, "Currency").value).toBe("GBP");
    expect(status(page)).toBe("Your earlier save went through, and the settings have changed since. This is what is saved now.");
  });

  it("says it is saved, and shows no settings until they are read again", async () => {
    put({ recordedCurrencies: ["EUR"] });
    const page = await mount();
    onRead = () => refusal("SETUP_BUSY", "Busy.", 503);
    await saveCurrency(page, "EUR");
    expect(status(page)).toBe("Saved.");
    expect(page.querySelector("select, dd")).toBeNull();
    expect(page.textContent).not.toMatch(/EUR|Euro/);
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    onRead = (answer) => answer();
    await press(page, CHECK);
    expect(status(page)).toBe("Saved.");
    expect(field(page, "Currency").value).toBe("EUR");
  });

  it.each([["and the read after it fails", 503], ["and the read after it agrees", 200]])("never gives back the owner's page to someone who is staff by then, %s", async (_name, code) => {
    put({ recordedCurrencies: ["USD", "EUR"] });
    const page = await mount(), answer = later<Response>(), check = later<Response>();
    onSave = () => answer.promise;
    await saveCurrency(page, "EUR");
    const mine = commit(saves[0]);
    put({ canEdit: false, recordedCurrencies: null });
    onRead = () => check.promise;
    await returnToTab("visibility");
    const staff = { ...room(), accountId: account };
    onRead = (read) => code === 200 ? read() : refusal("SETUP_BUSY", "Busy.", 503);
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

describe("someone else signs in between the page's reads", () => {
  it("never shows one account's venues beside another's settings", async () => {
    put({ currency: "GBP" }, 3);
    const answered: string[] = [];
    onList = (list) => {
      const answer = list();
      answered.push(account);
      if (answered.length === 1) { account = id(people + 1); contexts = [place(3, "Terrace"), place(2, "Shared room")]; }
      return answer;
    };
    const page = await mount();
    expect(answered).toEqual([id(people), id(people + 1)]);
    expect(page.textContent).not.toContain("Dining room");
    expect(page.textContent).toContain("Terrace");
  });

  it.each(["when the page opens", "on a return to the tab"])("never keeps another account's venues when the first one is back for the settings, %s", async (when) => {
    nav.query = `businessId=${id(1)}&venueId=${id(2)}`;
    const mine = account, listed: string[] = [];
    const swap: typeof onRead = (list) => {
      listed.push(account);
      if (listed.length > 1) return list();
      contexts = [place(2, "Dining room"), place(3, "Private cellar")]; account = id(people + 1);
      const answer = list();
      contexts = [place(2, "Dining room")]; account = mine;
      return answer;
    };
    if (when === "when the page opens") onList = swap;
    const page = await mount();
    if (when !== "when the page opens") { onList = swap; await returnToTab("visibility"); }
    expect(listed).toEqual([mine, mine]);
    expect(page.querySelector("h2")?.textContent).toBe("Dining room");
    expect(page.textContent).not.toContain("Private cellar");
  });

  it("opens the new account's own venue when it may not see the one that was listed", async () => {
    put({ currency: "GBP" }, 3);
    onRead = (read) => {
      if (account === id(people + 1)) return read();
      account = id(people + 1); contexts = [place(3, "Terrace")];
      return refusal("VENUE_SETTINGS_DENIED", "You don't have access to this venue's settings.", 403);
    };
    const page = await mount();
    expect(page.querySelector("h2")?.textContent).toBe("Terrace");
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it("says a refusal as it is when the same account is still signed in, after one more look", async () => {
    onList = vi.fn((list: () => Response) => list());
    onRead = () => refusal("VENUE_SETTINGS_DENIED", "You don't have access to this venue's settings.", 403);
    expect(alert(await mount())).toContain("You don't have access");
    expect(onList).toHaveBeenCalledTimes(2);
  });

  it("hides the earlier account's settings at once, before the new one's arrive, and for good when they don't", async () => {
    put({ currency: "EUR" });
    const page = await mount(), slow = later<Response>();
    account = id(people + 1);
    onRead = () => slow.promise;
    await returnToTab("visibility");
    expect(page.querySelector("select")).toBeNull();
    await slow.open(refusal("SETUP_BUSY", "Busy.", 503));
    expect(page.querySelector("select")).toBeNull();
    expect(alert(page)).toContain("Busy.");
  });

  it("closes the earlier account's form as soon as the settings name another one, also when nothing answers after that", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    onRead = (read) => { account = id(people + 1); readFails = true; return read(); };
    await returnToTab("visibility");
    expect(page.querySelector("select, h2")).toBeNull();
    expect(alert(page)).not.toContain("Anything you typed");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });

  it("saves nothing as another account, and takes the first one's choices off the screen", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    account = id(people + 1);
    readFails = true;
    await press(page, "Save these settings");
    expect(saves[0].accountId).toBe(id(people));
    expect(room().settingsVersion).toBe(0);
    expect(alert(page)).toContain("Someone else is signed in on this device now, so nothing was saved.");
    expect(page.querySelector("select, dd")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });

  it("drops a save's answer when another account has the same venue open by then", async () => {
    const page = await mount(), answer = later<Response>();
    onSave = () => answer.promise;
    await saveCurrency(page, "EUR");
    const mine = commit(saves[0]);
    account = id(people + 1);
    await returnToTab("visibility");
    expect(field(page, "Currency").value).toBe("EUR");
    await answer.open(mine);
    expect(page.textContent).not.toContain("Saved.");
    expect(field(page, "Currency").disabled).toBe(false);
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });
});

describe("the only venue changes under the same address", () => {
  it("shows the new venue's own settings, also when its version is lower", async () => {
    put({ currency: "EUR", settingsVersion: 4 });
    put({ currency: "GBP", settingsVersion: 1 }, 3);
    const page = await mount();
    expect(field(page, "Currency").value).toBe("EUR");
    contexts = [place(3, "Terrace")];
    await returnToTab("visibility");
    expect(page.querySelector("h2")?.textContent).toBe("Terrace");
    expect(field(page, "Currency").value).toBe("GBP");
    await saveCurrency(page, "USD");
    expect(saves[0]).toMatchObject({ venueId: id(3), expectedVersion: 1 });
    expect(status(page)).toBe("Saved.");
  });

  it("is not undone by a save for the earlier venue that is answered meanwhile", async () => {
    put({ currency: "EUR", settingsVersion: 4 });
    put({ currency: "GBP", settingsVersion: 1 }, 3);
    const page = await mount(), answer = later<Response>(), slow = later<Response>();
    onSave = () => answer.promise;
    await saveCurrency(page, "USD");
    contexts = [place(3, "Terrace")];
    onRead = () => slow.promise;
    await returnToTab("visibility");
    onRead = (read) => read();
    await answer.open(commit(saves[0]));
    await slow.open(Response.json({ ...room(3), accountId: account }));
    expect(page.querySelector("h2")?.textContent).toBe("Terrace");
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it.each([403, 401])("is not taken away by a late %i about the earlier venue", async (code) => {
    put({ currency: "GBP", settingsVersion: 1 }, 3);
    const page = await mount(), slow = later<Response>();
    onRead = () => slow.promise;
    await saveCurrency(page, "USD");
    contexts = [place(3, "Terrace")];
    onRead = (read) => read();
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
    onSave = () => { put({ recordedCurrencies: ["USD"] }); return refusal("VENUE_CURRENCY_IN_USE", "The currency can't change."); };
    await press(page, "Save these settings");
    expect(alert(page)).toBe("The currency can't change.");
    expect(field(page, "Currency").value).toBe("EUR");
    expect(find(page, "Check changes")!.disabled).toBe(true);
    expect(page.textContent).toContain("EUR can’t be chosen here.");
    await press(page, "Undo my changes");
    expect(field(page, "Currency").value).toBe("");
    expect(alert(page)).toBeUndefined();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    onSave = commit;
    await saveCurrency(page, "USD");
    expect(status(page)).toBe("Saved.");
  });
});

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
    onSave = network;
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
      onSave = commit;
      await press(page, "Check changes");
      await press(page, "Save these settings");
      expect(saves[1]).toEqual({ ...saves[0], requestKey: expect.any(String) });
      expect(saves[1].requestKey).not.toBe(saves[0].requestKey);
      expect(status(page)).toBe("Saved.");
    }
    expect(sessionStorage).toHaveLength(0);
  });

  it("lets an owner correct a choice they did not want, and only one of the two saves is made", async () => {
    put({ settingsVersion: 1, timeZone: "Europe/Paris" });
    const page = await mount();
    onSave = lost[1][1];
    await choose(page, "Time zone", "Europe/Rome");
    await press(page, "Check changes");
    await press(page, "Save these settings");
    await choose(page, "Time zone", "Europe/Lisbon");
    expect(alert(page)).toContain(UNKNOWN);
    await press(page, "Check changes");
    expect(alert(page)).toContain(UNKNOWN);
    // The first save arrives late, just before the second.
    onSave = (body) => { commit(saves[0]); return commit(body); };
    await press(page, "Save these settings");
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)).toEqual(["Rome, Europe", "Not set"]);
    expect(field(page, "Time zone").value).toBe("Europe/Lisbon");
    onSave = commit;
    await press(page, "Check changes");
    await press(page, "Save these settings");
    expect(room()).toMatchObject({ settingsVersion: 3, timeZone: "Europe/Lisbon" });
    expect(status(page)).toBe("Saved.");
  });

  it.each([["the same choice", "EUR"], ["another choice", "GBP"]])("never says nothing was saved when the first save arrives just before a second with %s", async (_name, second) => {
    const page = await mount();
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    onSave = (body) => { commit(saves[0]); return commit(body); };
    await saveCurrency(page, second);
    expect(page.textContent).not.toContain("Nothing you entered was saved.");
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
    expect(alert(page)).toBe(UNSURE);
  });

  it("still says the first save may arrive when a second one is refused for another reason", async () => {
    const page = await mount();
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    onSave = () => refusal("VENUE_CURRENCY_IN_USE", "The currency can't change.");
    await saveCurrency(page, "GBP");
    expect(alert(page)).toBe("The currency can't change. We also don’t know if your earlier save was made. It may still go through.");
    commit(saves[0]);
    await press(page, CHECK);
    expect(alert(page)).toBe(UNSURE);
  });

  it("says what became of it as soon as any read shows a newer version", async () => {
    const page = await mount();
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    commit(saves[0]);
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
    onSave = lost[1][1];
    if (zone) await choose(page, "Time zone", zone);
    await saveCurrency(page, "EUR");
    await choose(page, "Currency", "");
    commit(saves[0]);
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
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    await choose(page, "Currency", "GBP");
    put({ settingsVersion: 1, timeZone: "Europe/Rome", currency: "GBP" });
    await returnToTab("visibility");
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)).toEqual(["Rome, Europe", "British pound (GBP)"]);
  });

  it.each([["the same", "EUR"], ["other", "GBP"]])("shows the newest settings each time they change again, with %s choices", async (_name, choice) => {
    const page = await mount();
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    await choose(page, "Currency", choice);
    commit(saves[0]);
    await returnToTab("visibility");
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
    put({ settingsVersion: 2, timeZone: "Europe/Rome", currency: "USD" });
    await returnToTab("visibility");
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)).toEqual(["Rome, Europe", "US dollar (USD)"]);
    expect(field(page, "Time zone").value).toBe("Europe/Rome");
    onSave = commit;
    await saveCurrency(page, "GBP");
    expect(saves[1]).toMatchObject({ expectedVersion: 2, settings: { timeZone: "Europe/Rome", currency: "GBP" } });
    expect(status(page)).toBe("Saved.");
  });

  it.each([["changed", (page: Element) => choose(page, "Currency", "USD")], ["undone", (page: Element) => press(page, "Undo my changes")]])("drops the words of a refusal once the choices are %s, and keeps the doubt", async (_name, change) => {
    const page = await mount();
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    onSave = () => refusal("VENUE_CURRENCY_IN_USE", "The currency can't change.");
    await saveCurrency(page, "GBP");
    expect(alert(page)).toContain("The currency can't change.");
    await change(page);
    expect(alert(page)).not.toContain("The currency can't change.");
    expect(alert(page)).toContain(UNKNOWN);
  });

  it("does not say nothing was saved while an earlier save is in doubt and nothing can be read", async () => {
    const page = await mount();
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    onSave = (body) => { commit(saves[0]); readFails = true; return commit(body); };
    await saveCurrency(page, "GBP");
    expect(alert(page)).toBe(`${UNKNOWN}, and we can’t show what is saved now.`);
  });

  it("says when what is stored can't be read either, and looks again on request", async () => {
    const page = await mount();
    onSave = (body) => { readFails = true; return lost[2][1](body); };
    await saveCurrency(page, "EUR");
    expect(alert(page)).toBe(`${UNKNOWN}, and we can’t show what is saved now.`);
    readFails = false;
    await press(page, CHECK);
    expect(alert(page)).toBe(UNSURE);
  });

  it("can always be let go: undoing the choices frees the page, and still says the save may arrive", async () => {
    const page = await mount();
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await press(page, "Undo my changes");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    expect(requestWorkspaceNavigation("sign-out")).toBe(true);
    expect(closing()).toBe(true);
    expect(alert(page)).toContain("it may still go through");
    commit(saves[0]);
    await returnToTab("visibility");
    expect(field(page, "Currency").value).toBe("EUR");
    // The choices were given up, so it does not call them saved.
    expect(alert(page)).toBe(UNSURE);
  });

  it("stops waiting for a save that never answers", async () => {
    const stop = new AbortController(), limit = vi.spyOn(AbortSignal, "timeout").mockReturnValue(stop.signal);
    const page = await mount();
    onSave = (_body, signal) => new Promise((_done, fail) => signal?.addEventListener("abort", () => fail(signal.reason)));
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
    onSave = (body) => { commit(body); onRead = ended; return ended(); };
    await saveCurrency(page, "EUR");
    expect(alert(page)).toContain("Your session changed. Sign in again.");
    expect(page.textContent).not.toContain("Saved.");
    await press(page, "Try again");
    expect(page.textContent).toContain("Sign in to see venue settings.");
    expect(page.querySelector("select")).toBeNull();
    onRead = (answer) => answer();
    await returnToTab();
    expect(field(page, "Currency").value).toBe("EUR");
  });

  it("shows the settings to read only when the person is no longer an owner, and to change when they are again", async () => {
    const page = await mount();
    put({ canEdit: false, recordedCurrencies: null });
    onSave = () => refusal("SETUP_NOT_OWNER", "Only the restaurant's owner can change these settings.", 403);
    await saveCurrency(page, "EUR");
    await press(page, "Try again");
    expect(shown(page)).toEqual(["Not set", "Not set"]);
    expect(page.querySelector("select, button")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    put({ canEdit: true, recordedCurrencies: [] });
    onSave = commit;
    await returnToTab("visibility");
    await saveCurrency(page, "GBP");
    expect(status(page)).toBe("Saved.");
  });

  it.each(["a read", "a refused save"])("still says the first save may arrive after %s showed that the person was staff for a while", async (how) => {
    const page = await mount();
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    put({ canEdit: false, recordedCurrencies: null });
    onSave = () => refusal("SETUP_NOT_OWNER", "Only an owner can.", 403);
    if (how === "a refused save") await saveCurrency(page, "GBP");
    await returnToTab("visibility");
    expect(page.querySelector("select, button, [role=alert]")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    put({ canEdit: true, recordedCurrencies: [] });
    await returnToTab("visibility");
    expect(alert(page)).toContain("it may still go through");
    expect(alert(page)).not.toContain("Only an owner can.");
    commit(saves[0]);
    await returnToTab("visibility");
    expect(alert(page)).toBe(UNSURE);
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
  });

  it("removes a save that an earlier version of this page kept in the tab", async () => {
    sessionStorage.setItem(`terroir:pilot-setup:${account}:pending:venue-settings:${id(2)}`, "{}");
    sessionStorage.setItem(`terroir:pilot-setup:${account}:draft:places`, "Bar");
    await mount();
    expect(Object.keys({ ...sessionStorage })).toEqual([`terroir:pilot-setup:${account}:draft:places`]);
  });
});

describe("a save that is refused for who is asking", () => {
  const no = (code: number) => refusal(code === 401 ? "HTTP_401" : "SETUP_NOT_OWNER", code === 401 ? "Sign in again." : "Only an owner can.", code);

  it.each([401, 403])("takes the owner's page away at once on a %i, and gives it back only after a new read", async (code) => {
    put({ recordedCurrencies: ["EUR"] });
    const page = await mount();
    onSave = () => no(code);
    onRead = () => refusal("SETUP_BUSY", "Busy.", 503);
    await saveCurrency(page, "EUR");
    expect(alert(page)).toContain(code === 401 ? "Sign in again." : "Only an owner can.");
    for (const text of ["Try again", "Try again"]) {
      expect(visible(page).querySelector("select, dd, h2")).toBeNull();
      expect(visible(page).textContent).not.toMatch(/EUR|Euro/);
      await press(page, text);
    }
    expect(visible(page).querySelector("select, dd, h2")).toBeNull();
    onRead = (answer) => answer();
    await press(page, "Try again");
    expect(visible(page).querySelector("h2")?.textContent).toBe("Dining room");
    expect(field(page, "Currency").value).toBe("EUR");
  });

  it.each([401, 403, 409])("is not opened again after a %i by a read that was asked before it", async (code) => {
    const page = await mount(), answer = later<Response>(), slow = later<Response>(), old = { ...room(), accountId: account };
    onSave = () => answer.promise;
    await saveCurrency(page, "EUR");
    onRead = () => slow.promise;
    await returnToTab("visibility");
    await answer.open(code === 409 ? refusal("ACCOUNT_CHANGED", "Someone else is signed in.") : no(code));
    await slow.open(Response.json(old));
    expect(visible(page).querySelector("select, dd, h2")).toBeNull();
    expect(alert(page)).toContain({ 401: "Sign in again.", 403: "Only an owner can.", 409: "Someone else is signed in." }[code]);
  });
});

describe("a return to the tab", () => {
  const several = () => { contexts = [place(2, "Dining room"), place(3, "Terrace")]; };

  it("hides the page the moment someone comes back, before the check answers, and gives the choices and focus back", async () => {
    several();
    nav.query = `businessId=${id(1)}&venueId=${id(2)}`;
    const page = await mount(), slow = later<void>();
    await choose(page, "Currency", "EUR");
    const chosen = field(page, "Currency");
    chosen.focus();
    onRead = async (answer) => { await slow.promise; return answer(); };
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
    ["the venues", "gets no answer", () => { readFails = true; }],
    ["the settings", "are busy", () => { onRead = () => refusal("SETUP_BUSY", "Busy.", 503); }],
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
    readFails = false;
    onRead = (answer) => answer();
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
    readFails = true;
    await returnToTab("visibility");
    await press(page, "Clear what I typed");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    expect(closing()).toBe(true);
    readFails = false;
    await press(page, "Try again");
    expect(field(page, "Currency").value).toBe("");
    onSave = () => answer.promise;
    await saveCurrency(page, "GBP");
    readFails = true;
    await returnToTab("visibility");
    await press(page, "Clear what I typed");
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await answer.open(commit(saves[0]));
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    expect(visible(page).textContent).not.toContain("Dining room");
    readFails = false;
    await press(page, "Try again");
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it("gives the page the focus when a save was answered meanwhile and its button is gone", async () => {
    const page = await mount(), answer = later<Response>(), slow = later<void>();
    onSave = () => answer.promise;
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    find(page, "Save these settings")!.focus();
    await press(page, "Save these settings");
    onRead = async (read) => { await slow.promise; return read(); };
    await returnToTab("visibility");
    (document.activeElement as HTMLElement).blur();
    await answer.open(commit(saves[0]));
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
    readFails = true;
    await returnToTab("visibility");
    expect(visible(page).textContent).not.toMatch(/Dining room|Terrace/);
    expect(find(page, "Clear what I typed")).toBeUndefined();
    readFails = false;
    await press(page, "Try again");
    expect(visible(page).textContent).toContain("Terrace");
  });

  it("shows nothing of the earlier account when the check fails and then names another", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    readFails = true;
    await returnToTab("visibility");
    readFails = false;
    account = id(people + 1);
    contexts = [place(3, "Terrace")];
    await press(page, "Try again");
    expect(page.querySelector("h2")?.textContent).toBe("Terrace");
    expect(page.textContent).not.toContain("Dining room");
    expect(field(page, "Currency").value).toBe("");
  });

  it("asks for a sign-in when the session has ended", async () => {
    const page = await mount();
    onList = () => refusal("HTTP_401", "Sign in again to continue.", 401);
    await returnToTab("visibility");
    expect(page.textContent).toContain("Sign in to see venue settings.");
    expect(page.querySelector("select")).toBeNull();
  });
});

it("tries again when asked after a page that could not be opened", async () => {
  readFails = true;
  const page = await mount();
  expect(alert(page)).toBeTruthy();
  readFails = false;
  await press(page, "Try again");
  expect(page.querySelector("h2")?.textContent).toBe("Dining room");
});

describe("moving between venues and accounts", () => {
  it("asks which venue when there are several, and keeps unsaved choices from being left behind", async () => {
    contexts = [place(2, "Dining room"), place(3, "Terrace")];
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
    contexts = [place(2, "Dining room"), place(3, "Terrace")];
    put({ currency: "EUR", settingsVersion: 1 });
    put({ currency: "GBP", settingsVersion: 1 }, 3);
    nav.query = `businessId=${id(1)}&venueId=${id(2)}`;
    const page = await mount(), slow = later<Response>(), old = { ...room(), accountId: account };
    onRead = () => slow.promise;
    await returnToTab("visibility");
    onRead = (answer) => answer();
    nav.query = `businessId=${id(1)}&venueId=${id(3)}`;
    await page.again();
    expect(field(page, "Currency").value).toBe("GBP");
    await slow.open(Response.json(old));
    expect(field(page, "Currency").value).toBe("GBP");
    await saveCurrency(page, "USD");
    expect(saves[0]).toMatchObject({ venueId: id(3), expectedVersion: 1 });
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
