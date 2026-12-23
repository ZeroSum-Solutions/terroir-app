import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ query: "" }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/setup/venue", useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams(nav.query) }));

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { READ_LIMIT_MS, READ_TIMEOUT_MESSAGE } from "@/lib/pilot/read-fetch";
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
const as = (who: object) => Response.json({ ...stored, ...who, accountId: account });
const CLEARED = "Anything that wasn’t saved here was cleared.";
const lost: Send = () => { throw new TypeError("offline"); };

/** The list of venues, by number. */
const venues = (...numbers: number[]) => Response.json({ accountId: account, contexts: numbers.map((n) => ({
  kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(n), venueName: n === 2 ? "Dining room" : `Venue ${n}`,
  capabilities: { receive: true, correct: true, service: true, count: true, collection: false },
})) });

let page: HTMLElement, close: () => void, draw: () => void;
const settle = () => act(async () => { for (let turn = 0; turn < 4; turn += 1) await new Promise((done) => setTimeout(done, 0)); });
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sessionStorage.clear();
  nav.query = "";
  account = id(people += 10);
  reads = 0;
  stored = { version: 1, businessId: id(1), venueId: id(2), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, ...OWNER };
  onRead = now;
  onList = () => venues(2);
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
  draw = () => root.render(<VenueSettingsClient />);
  await act(async () => draw());
  await settle();
});
afterEach(async () => { await act(async () => close()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

const field = (label: string) => [...page.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))!.querySelector("select")!;
const press = async (text: string) => { await act(async () => button(text)!.click()); await settle(); };
const choose = (label: string, value: string) => act(async () => { const select = field(label); select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
const saveCurrency = async (code: string) => { await choose("Currency", code); await press("Check changes"); await press("Save these settings"); };
const returnToTab = async () => { await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); }); await settle(); };
const visit = async (n: number) => { nav.query = `businessId=${id(1)}&venueId=${id(n)}`; await act(async () => draw()); await settle(); };
const alert = () => page.querySelector("[role=alert]")?.textContent;
const button = (text: string) => [...page.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text));
/** What can be read on the page: nothing inside a hidden part. */
const readable = () => { const copy = page.cloneNode(true) as Element; copy.querySelectorAll("[hidden]").forEach((part) => part.remove()); return copy; };
const shown = () => [...page.querySelectorAll("dd")].map((item) => item.textContent);
const free = () => requestWorkspaceNavigation("/pilot");
function later() {
  let open!: (value: Response) => void;
  const promise = new Promise<Response>((done) => { open = done; });
  return { wait: () => promise, now: open, open: async (value: Response) => { await act(async () => open(value)); await settle(); } };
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

  it.each([["the staff answer", "check"], ["the owner's answer", "check"], ["the staff answer", "read after the save"], ["the owner's answer", "read after the save"]])("shows only what staff may see when %s comes first and the %s says staff, and asks once more", async (first, asker) => {
    const { check, after } = await overlap(), again = later(), asked = reads;
    const [staff, owner] = asker === "check" ? [check, after] : [after, check];
    onRead = again.wait;
    if (first === "the staff answer") { await staff.open(as(STAFF)); await owner.open(as(OWNER)); }
    else { await owner.open(as(OWNER)); await staff.open(as(STAFF)); }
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

  it.each(["is refused for now", "is never answered"])("shows no settings when the read asked once more %s, and tries again when asked", async (how) => {
    const { check, after } = await overlap(), asked = reads;
    const limits: (() => void)[] = [], real = window.setTimeout.bind(window);
    if (how === "is never answered") vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, wait?: number) => wait === READ_LIMIT_MS ? limits.push(run) : real(run, wait)) as typeof window.setTimeout);
    onRead = how === "is never answered" ? () => new Promise(() => {}) : busy;
    await check.open(as(STAFF));
    await after.open(as(OWNER));
    if (how === "is never answered") {
      expect(alert()).toBeUndefined();
      expect(page.querySelector("select")).toBeNull();
      await act(async () => limits.forEach((end) => end()));
      await settle();
      vi.restoreAllMocks();
    }
    expect(page.querySelector("select")).toBeNull();
    expect(readable().querySelector("select, dd, h2")).toBeNull();
    expect(readable().textContent).not.toMatch(/USD|Euro|Dining room/);
    expect(alert()).toBe(how === "is never answered" ? READ_TIMEOUT_MESSAGE : "Busy.");
    expect(button("Clear what I typed")).toBeUndefined();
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
  expect(alert()).toBe(`Busy. ${CLEARED}`);
  expect(free()).toBe(true);
  await press("Try again");
  expect(alert()).toBe("Busy.");
  onList = list;
  onRead = now;
  await press("Try again");
  expect(field("Currency").value).toBe("");
  expect(page.textContent).not.toContain("cleared");
});

it.each(["opens", "is busy", "cannot be reached"])("says nothing was cleared to another account whose page %s after the refusal", async (how) => {
  await choose("Currency", "EUR");
  const list = onList;
  onRead = () => {
    account = id(people + 1);
    onRead = how === "is busy" ? busy : now;
    return denied();
  };
  if (how === "cannot be reached") onRead = () => { onList = busy; return denied(); };
  await returnToTab();
  if (how === "cannot be reached") await returnToTab();
  if (how === "opens") expect(field("Currency").value).toBe("");
  else expect(alert()).toBe("Busy.");
  expect(page.textContent).not.toMatch(/cleared|dropped/);
  onList = list;
});

it("says that anything unsaved was cleared when an owner becomes staff, until they are an owner again", async () => {
  await choose("Currency", "EUR");
  put(STAFF);
  for (const _check of [1, 2]) {
    await returnToTab();
    expect(shown()).toEqual(["Not set", "Not set"]);
    expect(page.textContent).toContain(CLEARED);
  }
  for (const who of [OWNER, STAFF, OWNER]) {
    put(who);
    await returnToTab();
    expect(page.textContent?.includes(CLEARED)).toBe(who === STAFF);
  }
});

it("still says that anything unsaved was cleared when the owner became staff behind the hidden page", async () => {
  const slow = await slowRead(), check = later();
  await choose("Time zone", "Europe/Paris");
  onRead = check.wait;
  await returnToTab();
  put(STAFF);
  onRead = now;
  await slow.open(now());
  await check.open(now());
  expect(readable().querySelectorAll("dd")).toHaveLength(2);
  expect(readable().textContent).toContain(CLEARED);
});

it("says that anything unsaved was cleared when the venue is no longer listed, until the next check", async () => {
  await choose("Currency", "EUR");
  onList = () => Response.json({ accountId: account, contexts: [] });
  await returnToTab();
  expect(page.textContent).toContain(CLEARED);
  expect(free()).toBe(true);
  await returnToTab();
  expect(page.textContent).toContain("once you work at a venue");
  expect(page.textContent).not.toMatch(/cleared|dropped/);
});

it("stops asking to save or undo what was cleared, also for the next account", async () => {
  const UNDO = "Save or undo it, then switch venues.";
  onList = () => venues(2, 3);
  await visit(2);
  await choose("Currency", "EUR");
  await choose("Venue", id(3));
  expect(page.textContent).toContain(UNDO);
  onList = () => venues(3, 4);
  await returnToTab();
  expect(page.querySelector("[role=status]")?.textContent).toBe(CLEARED);
  expect(page.textContent).not.toContain(UNDO);
  account = id(people + 1);
  await returnToTab();
  expect(field("Venue").value).toBe("");
  expect(page.textContent).not.toContain(UNDO);
});

it("says nothing of clearing to someone who comes as staff, or is refused after that", async () => {
  await act(async () => close());
  const root = createRoot(page);
  close = () => root.unmount();
  put(STAFF);
  await act(async () => root.render(<VenueSettingsClient />));
  await settle();
  for (const answer of [now, busy, denied]) {
    onRead = answer;
    await returnToTab();
    expect(page.textContent).not.toMatch(/cleared|dropped|Anything you typed/);
  }
  expect(alert()).toBe("No access.");
});

it.each(["the read after it", "a check already on its way", "a later check"])("says nothing of clearing when %s says staff after a confirmed save", async (which) => {
  const save = later(), check = later(), sent: Record<string, unknown>[] = [];
  onSave = (body) => { sent.push(body); return save.wait(); };
  await saveCurrency("EUR");
  const saved = await commit(sent[0]);
  if (which === "a check already on its way") { onRead = check.wait; await returnToTab(); }
  if (which !== "a later check") put(STAFF);
  // The check that was on its way is the one that says it: the read after the save stays out.
  onRead = which === "a check already on its way" ? later().wait : now;
  await save.open(saved);
  await check.open(now());
  if (which === "a later check") { put(STAFF); await returnToTab(); }
  expect(shown()).toEqual(["Not set", "Euro (EUR)"]);
  expect(page.textContent).not.toMatch(/cleared|dropped/);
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
  onSave = (body) => { sent.push(body); return commit(body); };
  await press("Save these settings");
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual({ accountId: account, requestKey: expect.any(String), businessId: id(1), venueId: id(2), expectedVersion: 1, settings: { timeZone: "Europe/Paris", dayStartHour: null, currency: "EUR" } });
  expect(page.textContent).toContain("Saved.");
});

/** A save whose own read afterwards is still on its way, while a later check has shown the owner's page. */
async function slowRead() {
  const slow = later();
  onRead = slow.wait;
  await saveCurrency("EUR");
  onRead = now;
  await returnToTab();
  return slow;
}

it("takes no notice of an older version that arrives late, also not for what it says about who may edit", async () => {
  const slow = await slowRead(), check = later(), old = now();
  put({ settingsVersion: 2 });
  await returnToTab();
  onRead = check.wait;
  await returnToTab();
  await slow.open(old);
  const asked = reads;
  onRead = busy;
  await check.open(as(STAFF));
  expect(reads).toBe(asked);
  expect(readable().querySelector("h2")?.textContent).toBe("Dining room");
  expect(alert()).toBeUndefined();
});

it("closes the form after a save is refused with a 403, and says once that anything unsaved was cleared", async () => {
  onSave = () => refusal("SETUP_NOT_OWNER", 403, "Only an owner can.");
  await saveCurrency("EUR");
  onRead = busy;
  for (const words of [`Only an owner can. ${CLEARED}`, "Busy."]) {
    expect(page.querySelector("select, form")).toBeNull();
    expect(alert()).toBe(words);
    expect(button("Clear what I typed")).toBeUndefined();
    await press("Try again");
  }
  onRead = now;
  await press("Try again");
  expect(field("Currency").value).toBe("");
  expect(page.textContent).not.toContain("cleared");
});

it("is not changed or checked again by an earlier read once a save was refused with a 401", async () => {
  const slow = await slowRead();
  onSave = () => refusal("HTTP_401", 401, "Sign in again.");
  await choose("Time zone", "Europe/Paris");
  await press("Check changes");
  await press("Save these settings");
  const asked = reads;
  await slow.open(as(STAFF));
  expect(reads).toBe(asked);
  expect(alert()).toBe("Sign in again. Anything you typed is still here.");
  await press("Try again");
  expect(field("Time zone").value).toBe("Europe/Paris");
});

it("is not closed by a refusal of a read from before it was closed and opened again", async () => {
  const slow = await slowRead();
  onRead = denied;
  await returnToTab();
  expect(page.querySelector("select")).toBeNull();
  onRead = now;
  await press("Try again");
  await choose("Currency", "GBP");
  await slow.open(denied());
  expect(field("Currency").value).toBe("GBP");
});

it.each([["refused", denied], ["answered for staff", () => as(STAFF)]])("keeps a new draft when a read from before going to another venue and back is %s", async (_how, answer) => {
  onList = () => venues(2, 3);
  await visit(2);
  const old = later();
  onRead = old.wait;
  await saveCurrency("EUR");
  onRead = () => as({ venueId: id(3) });
  await visit(3);
  onRead = now;
  await visit(2);
  await choose("Currency", "GBP");
  await old.open(answer());
  expect(field("Currency").value).toBe("GBP");
});

it("never shows settings older than a confirmed save, also when the person was staff meanwhile", async () => {
  put({ settingsVersion: 1, currency: "USD", recordedCurrencies: ["EUR"] });
  await returnToTab();
  const save = later(), sent: Record<string, unknown>[] = [];
  onSave = (body) => { sent.push(body); return save.wait(); };
  await saveCurrency("EUR");
  onRead = () => as(STAFF);
  await returnToTab();
  onRead = busy;
  await save.open(await commit(sent[0]));
  expect(page.querySelector("select, dd")).toBeNull();
  expect(page.textContent).not.toMatch(/USD|US dollar|cleared|dropped/);
  onRead = now;
  await press("Check what is saved now");
  expect(field("Currency").value).toBe("EUR");
});

it("says that anything unsaved was cleared while two reads disagree, and no longer once the owner's page is back", async () => {
  const slow = await slowRead();
  await choose("Time zone", "Europe/Paris");
  const again = later();
  onRead = again.wait;
  await slow.open(as(STAFF));
  expect(page.textContent).toContain(CLEARED);
  await again.open(now());
  expect(field("Time zone").value).toBe("");
  expect(page.textContent).not.toMatch(/cleared|dropped/);
});

it.each(["a check", "a save"])("acts on a 403 for %s when the rest of the answer never comes", async (what) => {
  const stalled = () => ({ ok: false, status: 403, json: () => new Promise(() => {}) }) as unknown as Response;
  await choose("Currency", "EUR");
  if (what === "a save") { onSave = stalled; await press("Check changes"); await press("Save these settings"); }
  else { onRead = stalled; await returnToTab(); }
  await vi.waitFor(async () => { await settle(); expect(page.querySelector("select, form")).toBeNull(); expect(alert()).toContain(CLEARED); }, 4000);
  expect(free()).toBe(true);
});

describe("a save answered in the same moment as a check that closed its form", () => {
  /** A save and a check on their way; the check is answered first, and React has not drawn anything in between. */
  async function together(checked: () => Response, saved: () => Response, after: () => Response) {
    const save = later(), check = later();
    onSave = save.wait;
    await saveCurrency("EUR");
    onRead = check.wait;
    await returnToTab();
    const next = later();
    onRead = next.wait;
    const list = onList, listing = later();
    onList = listing.wait;
    await act(async () => {
      check.now(checked());
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      save.now(saved());
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
    onList = list;
    await listing.open(await list());
    await next.open(after());
  }

  it.each([["403", () => refusal("SETUP_NOT_OWNER", 403, "Only an owner can.")], ["401", () => refusal("HTTP_401", 401, "Sign in again.")]])("never stays loading when the check and then the save (%s) are refused", async (_code, saved) => {
    await together(denied, saved, now);
    expect(page.textContent).not.toContain("Loading");
    expect(alert()).toBe(`No access. ${CLEARED}`);
    expect(button("Try again")).toBeDefined();
  });

  it.each([["403", () => refusal("SETUP_NOT_OWNER", 403, "Only an owner can.")], ["another account", () => refusal("ACCOUNT_CHANGED", 409, "Someone else.")]])("shows the next account its own venue, not the first one's refused save (%s)", async (_code, saved) => {
    await together(() => { account = id(people + 1); return now(); }, saved, now);
    expect(alert()).toBeUndefined();
    expect(field("Currency").value).toBe("");
  });
});

it("never gives the form back after a save was refused with a 403, also when the next check brings an older version", async () => {
  put({ settingsVersion: 2 });
  await returnToTab();
  onSave = () => refusal("SETUP_NOT_OWNER", 403, "Only an owner can.");
  await saveCurrency("EUR");
  onRead = () => Response.json({ ...stored, ...STAFF, settingsVersion: 1, accountId: account });
  await press("Try again");
  expect(page.querySelector("select, form, button")).toBeNull();
  expect(page.textContent).toContain("Only the restaurant’s owner can change these.");
  expect(page.textContent).toContain(CLEARED);
});
