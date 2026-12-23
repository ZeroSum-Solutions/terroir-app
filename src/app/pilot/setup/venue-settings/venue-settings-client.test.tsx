import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ query: "", replace: vi.fn(), device: "Europe/Lisbon" as string | null }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/setup/venue", useRouter: () => ({ replace: nav.replace }), useSearchParams: () => new URLSearchParams(nav.query) }));
vi.mock("@/domains/pilot/venue-settings/time-zones", async (original) => ({ ...await original<typeof import("@/domains/pilot/venue-settings/time-zones")>(), deviceTimeZone: () => nav.device }));

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { listWords } from "./settings-words";
import { VenueSettingsClient } from "./venue-settings-client";

type Body = { requestKey: string; businessId: string; venueId: string; expectedVersion: number; settings: Record<string, unknown> };
type Room = Record<string, unknown> & { settingsVersion: number };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const API = "/api/pilot/setup/venue-settings", capabilities = { receive: true, correct: true, service: true, count: true, collection: false };
const place = (n: number, venueName: string) => ({ kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(n), venueName, capabilities });
const at = "2026-12-22T18:42:00.000000Z", UNKNOWN = "We don’t know if this was saved", CHECK = "Check what is saved";
const refusal = (code: string, message: string, status = 409) => Response.json({ code, message }, { status });

let people = 90;
let contexts: unknown[], rooms: Map<string, Room>, account: string, readFails: boolean;
let receipts: Map<string, object>, saves: Body[];
const roots: Root[] = [];
/** What the network does to a save, and to a read, after the server has handled it. */
let onSave: (body: Body) => Response | Promise<Response>, onRead: (answer: () => Response) => Response | Promise<Response>, onList: typeof onRead;

const room = (n = 2) => rooms.get(id(n))!;
const put = (change: object, n = 2) => rooms.set(id(n), { ...room(n), ...change });
/** The server's own rules: a key is answered once and then repeated, and a save names the version it was made from. */
function commit(body: Body): Response {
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
    if (init?.method === "POST") { const body = JSON.parse(String(init.body)) as Body; saves.push(body); return onSave(body); }
    if (readFails) throw new TypeError("offline");
    if (url === "/api/pilot/account") return Response.json({ accountId: account, email: null });
    if (url === "/api/pilot/workspaces") return onList(() => Response.json({ contexts }));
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
    expect(saves).toEqual([{ requestKey: expect.any(String), businessId: id(1), venueId: id(2), expectedVersion: 0, settings: { timeZone: "Europe/Paris", dayStartHour: null, currency: "EUR" } }]);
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

  it("keeps the time there moving, and says so when this device can't show it", async () => {
    put({ timeZone: "Europe/Paris" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-12-22T18:42:30Z");
    const ticks: (() => void)[] = [];
    const real = window.setTimeout.bind(window);
    vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, wait?: number) => wait === 30_000 ? ticks.push(run) : real(run, wait)) as typeof window.setTimeout);
    const page = await mount();
    expect(page.textContent).toMatch(/It is .*7:42/);
    vi.setSystemTime("2026-12-22T18:43:00Z");
    expect(ticks.length).toBeGreaterThan(0);
    await act(async () => ticks.at(-1)!());
    expect(page.textContent).toMatch(/It is .*7:43/);
    vi.restoreAllMocks();
    put({ timeZone: "Europe/Nowhere" });
    expect((await mount()).textContent).toContain("This device can’t show the time there.");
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

  it.each<[string, object]>([["another venue", { venueId: id(3) }], ["another business", { businessId: id(7) }], ["another account", { accountId: id(9001) }]])("never shows the settings of %s after a refusal, and reads again on request", async (_name, change) => {
    const page = await mount();
    await choose(page, "Currency", "GBP");
    await press(page, "Check changes");
    put({ settingsVersion: 4, currency: "EUR" });
    onRead = () => Response.json({ ...room(), accountId: account, currency: "JPY", ...change });
    await press(page, "Save these settings");
    expect(page.textContent).not.toContain("JPY");
    expect(alert(page)).toContain("Nothing you entered was saved.");
    expect(page.querySelector("select")).toBeNull();
    onRead = (answer) => answer();
    await press(page, "Check what is saved now");
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
    expect(field(page, "Currency").value).toBe("GBP");
  });

  it("does not let an older read undo what a newer answer showed", async () => {
    const page = await mount(), slow = later<Response>();
    const old = { ...room(), accountId: account };
    onRead = () => slow.promise;
    await returnToTab("visibility");
    onRead = (answer) => answer();
    await saveCurrency(page, "EUR");
    expect(field(page, "Currency").value).toBe("EUR");
    await slow.open(Response.json(old));
    expect(field(page, "Currency").value).toBe("EUR");
    await saveCurrency(page, "GBP");
    expect(saves[1].expectedVersion).toBe(1);
  });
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

  it("says so when it never gets both from one account", async () => {
    let turn = 0;
    onRead = (read) => { account = id(people + (turn += 1) % 9); return read(); };
    const page = await mount();
    expect(alert(page)).toContain("Someone else signed in while this page was loading.");
    expect(page.textContent).not.toContain("Dining room");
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

  it.each(lost)("after %s, says so and sends exactly the same save again", async (_name, network) => {
    const page = await mount();
    onSave = network;
    await saveCurrency(page, "EUR");
    expect(page.textContent).toContain(UNKNOWN);
    expect(page.textContent).not.toContain("Saved.");
    expect(alert(page)).toBeTruthy();
    expect(shown(page)).toEqual(["Not set becomes Euro (EUR)"]);
    expect(page.querySelector("select")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    onSave = commit;
    await press(page, "Send the same save again");
    expect(saves).toHaveLength(2);
    expect(saves[1]).toEqual(saves[0]);
    expect(room()).toMatchObject({ settingsVersion: 1, currency: "EUR" });
    expect(status(page)).toBe("Saved.");
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    expect(sessionStorage).toHaveLength(0);
  });

  it.each(["with this tab's storage", "when this tab can't store anything"])("keeps the exact save after leaving the page, %s", async (how) => {
    if (how.startsWith("when")) vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    let page = await mount();
    onSave = lost[2][1];
    await saveCurrency(page, "EUR");
    await leave();
    page = await mount();
    expect(page.textContent).toContain(UNKNOWN);
    onSave = commit;
    await press(page, "Send the same save again");
    expect(saves[1]).toEqual(saves[0]);
    expect(room().settingsVersion).toBe(1);
    expect(status(page)).toBe("Saved.");
  });

  it("does not show one account's unanswered save to another", async () => {
    onSave = lost[1][1];
    await saveCurrency(await mount(), "EUR");
    await leave();
    account = id(people + 1);
    let page = await mount();
    expect(page.textContent).not.toContain(UNKNOWN);
    expect(field(page, "Currency").value).toBe("");
    await leave();
    account = id(people);
    page = await mount();
    expect(page.textContent).toContain(UNKNOWN);
  });

  it("does not present an old save as the current settings when someone saved after it", async () => {
    const page = await mount();
    onSave = lost[2][1];
    await saveCurrency(page, "EUR");
    put({ settingsVersion: 2, currency: "GBP" });
    onSave = commit;
    await press(page, "Send the same save again");
    expect(status(page)).toBe("Your earlier save went through, and the settings have changed since. This is what is saved now.");
    expect(field(page, "Currency").value).toBe("GBP");
    await saveCurrency(page, "USD");
    expect(saves[2].expectedVersion).toBe(2);
  });

  it("does not guess the current settings when they can't be read after a repeated answer", async () => {
    const page = await mount();
    onSave = lost[2][1];
    await saveCurrency(page, "EUR");
    onSave = commit;
    readFails = true;
    await press(page, "Send the same save again");
    expect(page.textContent).toContain("Your earlier save went through, but we can’t show what is saved now.");
    expect(page.querySelector("select")).toBeNull();
    readFails = false;
    await press(page, "Check what is saved now");
    expect(field(page, "Currency").value).toBe("EUR");
  });

  it("keeps the exact save while it can still arrive, also after a look at what is stored", async () => {
    put({ settingsVersion: 2, currency: "USD" });
    let page = await mount();
    onSave = lost[1][1];
    await saveCurrency(page, "EUR");
    await press(page, CHECK);
    // Nothing is stored yet, and the save may still be on its way: it is not called lost, and it can't be left behind.
    expect(page.textContent).toContain(UNKNOWN);
    expect(alert(page)).toBe("That save isn’t there yet, but it may still go through. Send the same save again to be sure.");
    expect(page.querySelector("select")).toBeNull();
    // It is kept for later, so nobody is held on this page, or kept from signing out, until an answer comes.
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    // Closing the tab would lose it, so the browser asks first.
    expect(closing()).toBe(false);
    await leave();
    page = await mount();
    expect(page.textContent).toContain(UNKNOWN);
    commit(saves[0]);
    await press(page, CHECK);
    expect(status(page)).toBe("Your choices are saved.");
    expect(field(page, "Currency").value).toBe("EUR");
    expect(closing()).toBe(true);
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    expect(sessionStorage).toHaveLength(0);
  });

  it("lets the person see what is saved: unreadable, saved, or changed by someone else", async () => {
    let page = await mount();
    onSave = lost[2][1];
    await saveCurrency(page, "EUR");
    readFails = true;
    await press(page, CHECK);
    expect(page.textContent).toContain(UNKNOWN);
    readFails = false;
    await press(page, CHECK);
    expect(status(page)).toBe("Your choices are saved.");
    expect(find(page, "Check changes")!.disabled).toBe(true);

    onSave = lost[1][1];
    await saveCurrency(page, "GBP");
    put({ settingsVersion: 5, currency: "USD" });
    await press(page, CHECK);
    expect(alert(page)).toContain("These settings changed after you sent that save.");
    expect(shown(page)).toEqual(["Not set", "US dollar (USD)"]);
    expect(field(page, "Currency").value).toBe("GBP");
    await leave();
    page = await mount();
    expect(page.textContent).not.toContain(UNKNOWN);
  });

  it("asks for a sign-in when the session ended, and still has the save afterwards", async () => {
    const page = await mount();
    onSave = (body) => { commit(body); return refusal("HTTP_401", "Your session changed. Sign in again.", 401); };
    await saveCurrency(page, "EUR");
    expect(page.textContent).toContain("Sign in to see venue settings.");
    expect(page.textContent).not.toContain("Saved.");
    onSave = commit;
    await returnToTab();
    expect(page.textContent).toContain(UNKNOWN);
    await press(page, "Send the same save again");
    expect(saves[1]).toEqual(saves[0]);
    expect(status(page)).toBe("Saved.");
  });

  it("shows the settings to read only when the person is no longer an owner", async () => {
    const page = await mount();
    onSave = lost[2][1];
    await saveCurrency(page, "EUR");
    put({ canEdit: false, recordedCurrencies: null });
    onSave = () => refusal("SETUP_NOT_OWNER", "Only the restaurant's owner can change these settings.", 403);
    await press(page, "Send the same save again");
    expect(shown(page)).toEqual(["Not set", "Euro (EUR)"]);
    expect(page.querySelector("select, button")).toBeNull();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });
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

  it("keeps the choices when a check on return gets no answer, and drops them when the account changes", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    readFails = true;
    await returnToTab("visibility");
    expect(field(page, "Currency").value).toBe("EUR");
    readFails = false;
    await returnToTab();
    expect(field(page, "Currency").value).toBe("");
  });

  it("names lists plainly", () => {
    expect(listWords(["USD", "EUR", "GBP"])).toBe("USD, EUR and GBP");
  });
});
