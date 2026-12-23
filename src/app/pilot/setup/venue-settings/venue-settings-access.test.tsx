import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/setup/venue", useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { VenueSettingsClient } from "./venue-settings-client";

/** Who may see and change the settings, when that changes while the page's own reads and saves are still on their way. */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const UNKNOWN = "We don’t know if this was saved", UNSURE = "We couldn’t confirm that save. Look at what is saved now.";
const refusal = (code: string, status: number, message = "Refused.") => Response.json({ code, message }, { status });
const busy = () => refusal("SETUP_BUSY", 503, "Busy."), denied = () => refusal("VENUE_SETTINGS_DENIED", 403, "No access.");
const OWNER = { canEdit: true, recordedCurrencies: ["USD", "EUR"] }, STAFF = { canEdit: false, recordedCurrencies: null };
type Send = (body: Record<string, unknown>) => Response | Promise<Response>;

let people = 900;
let account: string, stored: Record<string, unknown> & { settingsVersion: number };
/** Each read of the settings and the list, and each save, in the order they were asked. */
let onRead: () => Response | Promise<Response>, onList: typeof onRead, onSave: Send, reads: number;
const now = () => Response.json({ ...stored, accountId: account });
const put = (change: object) => { stored = { ...stored, ...change }; };
const commit: Send = (body) => {
  if (body.expectedVersion !== stored.settingsVersion) return refusal("VENUE_SETTINGS_STALE", 409, "Nothing you entered was saved.");
  put({ ...body.settings as object, settingsVersion: stored.settingsVersion + 1 });
  return Response.json({ version: 1, kind: "venue_settings", businessId: id(1), venueId: id(2), settingsVersion: stored.settingsVersion, ...body.settings as object, outcome: "saved", replayed: false });
};
const lost: Send = () => { throw new TypeError("offline"); };

let page: HTMLElement, close: () => void;
const settle = () => act(async () => { for (let turn = 0; turn < 4; turn += 1) await new Promise((done) => setTimeout(done, 0)); });
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sessionStorage.clear();
  account = id(people += 10);
  reads = 0;
  stored = { version: 1, businessId: id(1), venueId: id(2), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, ...OWNER };
  const capabilities = { receive: true, correct: true, service: true, count: true, collection: false };
  onRead = now;
  onList = () => Response.json({ accountId: account, contexts: [{ kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(2), venueName: "Dining room", capabilities }] });
  onSave = commit;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return onSave(JSON.parse(String(init.body)));
    if (url === "/api/pilot/workspaces") return onList();
    reads += 1;
    return onRead();
  }));
  page = document.createElement("div");
  document.body.append(page);
  const root = createRoot(page);
  close = () => root.unmount();
  await act(async () => root.render(<VenueSettingsClient />));
  await settle();
});
afterEach(async () => { await act(async () => close()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

const field = (label: string) => [...page.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))!.querySelector("select")!;
const press = async (text: string) => { await act(async () => [...page.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text))!.click()); await settle(); };
const choose = (label: string, value: string) => act(async () => { const select = field(label); select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
const saveCurrency = async (code: string) => { await choose("Currency", code); await press("Check changes"); await press("Save these settings"); };
const returnToTab = async () => { await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); }); await settle(); };
const alert = () => page.querySelector("[role=alert]")?.textContent;
const shown = () => [...page.querySelectorAll("dd")].map((item) => item.textContent);
const free = () => requestWorkspaceNavigation("/pilot");
function later() {
  let open!: (value: Response) => void;
  const promise = new Promise<Response>((done) => { open = done; });
  return { wait: () => promise, open: async (value: Response) => { await act(async () => open(value)); await settle(); } };
}

it.each<[string, () => Response]>([
  ["names another account", () => { account = id(people + 1); return now(); }],
  ["is refused", denied],
  ["finds nobody signed in", () => refusal("HTTP_401", 401)],
])("is not opened again by an earlier check once the read after a save %s", async (_name, answer) => {
  const save = later(), check = later(), sent: Record<string, unknown>[] = [];
  onSave = (body) => { sent.push(body); return save.wait(); };
  await saveCurrency("EUR");
  const saved = await commit(sent[0]);
  onRead = check.wait;
  await returnToTab();
  const old = now();
  onRead = answer;
  await save.open(saved);
  expect(page.querySelector("select, dd, h2")).toBeNull();
  await check.open(old);
  expect(page.querySelector("select, dd, h2")).toBeNull();
  onRead = now;
  await returnToTab();
  expect(field("Currency").value).toBe("EUR");
});

describe("two reads on their way at once that disagree about who may edit", () => {
  /** A return to the tab and the read after a save, both asked before either is answered. */
  async function overlap() {
    const save = later(), check = later(), after = later(), sent: Record<string, unknown>[] = [];
    onSave = (body) => { sent.push(body); return save.wait(); };
    await saveCurrency("EUR");
    const saved = await commit(sent[0]);
    onRead = check.wait;
    await returnToTab();
    onRead = after.wait;
    await save.open(saved);
    return { check, after };
  }
  const as = (who: object) => Response.json({ ...stored, ...who, accountId: account });

  it.each(["the staff answer", "the owner's answer"])("shows only what staff may see when %s comes first, and asks once more", async (first) => {
    const { check, after } = await overlap(), again = later(), asked = reads;
    onRead = again.wait;
    if (first === "the staff answer") { await check.open(as(STAFF)); await after.open(as(OWNER)); }
    else { await after.open(as(OWNER)); await check.open(as(STAFF)); }
    expect(page.querySelector("select, button")).toBeNull();
    expect(shown()).toEqual(["Not set", "Euro (EUR)"]);
    expect(page.textContent).not.toContain("USD");
    expect(reads).toBe(asked + 1);
    await again.open(as(OWNER));
    expect(field("Currency").value).toBe("EUR");
    expect(reads).toBe(asked + 1);
  });

  it("stays with what staff may see when the read asked once more says staff again", async () => {
    const { check, after } = await overlap(), asked = reads;
    onRead = () => as(STAFF);
    await check.open(as(STAFF));
    await after.open(as(OWNER));
    expect(page.querySelector("select, button")).toBeNull();
    expect(shown()).toEqual(["Not set", "Euro (EUR)"]);
    expect(reads).toBe(asked + 1);
  });

  it("never shows the owner's view when the read asked once more gets no answer, and tries again when asked", async () => {
    const { check, after } = await overlap(), asked = reads;
    onRead = busy;
    await check.open(as(STAFF));
    await after.open(as(OWNER));
    expect(page.querySelector("select")).toBeNull();
    expect(page.textContent).not.toContain("USD");
    expect(alert()).toContain("Busy.");
    expect(reads).toBe(asked + 1);
    onRead = () => as(OWNER);
    await press("Try again");
    expect(field("Currency").value).toBe("EUR");
  });
});

describe("an owner who is staff for a while", () => {
  const demoteAndRestore = async () => {
    put(STAFF);
    await returnToTab();
    expect(page.querySelector("select, button")).toBeNull();
    put({ ...OWNER, settingsVersion: stored.settingsVersion + 1, timeZone: "Europe/Rome", currency: "USD" });
    await returnToTab();
  };

  it.each(["choosing", "checking"])("starts from what is stored by then, not from choices left while %s", async (when) => {
    await choose("Currency", "EUR");
    if (when === "checking") await press("Check changes");
    await demoteAndRestore();
    expect(field("Time zone").value).toBe("Europe/Rome");
    expect(field("Currency").value).toBe("USD");
    expect(free()).toBe(true);
  });

  it("is not told of an old save again", async () => {
    await saveCurrency("EUR");
    expect(page.textContent).toContain("Saved.");
    await demoteAndRestore();
    expect(page.querySelector("[role=status], [role=alert]")).toBeNull();
  });

  it("is still told that an unanswered save may have been made", async () => {
    onSave = lost;
    await saveCurrency("EUR");
    await demoteAndRestore();
    expect(alert()).toBe(UNSURE);
    expect(field("Currency").value).toBe("USD");
    expect(page.textContent).not.toContain("Your own choices are still below");
  });

  it("starts from what is stored also when only a refused save showed it", async () => {
    onSave = () => refusal("SETUP_NOT_OWNER", 403, "Only an owner can.");
    await saveCurrency("EUR");
    put({ settingsVersion: 1, timeZone: "Europe/Rome", currency: "USD" });
    await press("Try again");
    expect(field("Time zone").value).toBe("Europe/Rome");
    expect(field("Currency").value).toBe("USD");
    expect(free()).toBe(true);
  });
});

it("closes the form when the settings are refused, also when nothing answers after that", async () => {
  await choose("Currency", "EUR");
  const list = onList;
  onRead = () => { onList = busy; return denied(); };
  await returnToTab();
  expect(page.querySelector("select, h2")).toBeNull();
  expect(alert()).not.toContain("Anything you typed");
  expect(free()).toBe(true);
  onList = list;
  onRead = now;
  await press("Try again");
  expect(field("Currency").value).toBe("");
});

it.each(["undone after it got no answer", "cleared while it was being sent"])("never brings back a choice that was %s", async (how) => {
  const sent: Record<string, unknown>[] = [], save = later();
  onSave = (body) => { sent.push(body); return how.startsWith("undone") ? lost(body) : save.wait(); };
  await saveCurrency("EUR");
  if (how.startsWith("undone")) await press("Undo my changes");
  else {
    onRead = busy;
    await returnToTab();
    await press("Clear what I typed");
    await save.open(busy());
    onRead = now;
    await press("Try again");
  }
  expect(alert()).toContain(UNKNOWN);
  await choose("Time zone", "Europe/Paris");
  await commit(sent[0]);
  await returnToTab();
  expect(alert()).toBe(UNSURE);
  expect(field("Currency").value).toBe("EUR");
  await press("Check changes");
  expect(shown()).toEqual(["Not set becomes Paris, Europe"]);
});
