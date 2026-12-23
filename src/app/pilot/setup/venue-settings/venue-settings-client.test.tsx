import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ query: "", replace: vi.fn(), device: "Europe/Lisbon" as string | null }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/setup/venue", useRouter: () => ({ replace: nav.replace }), useSearchParams: () => new URLSearchParams(nav.query) }));

vi.mock("@/domains/pilot/venue-settings/time-zones", async (original) => ({ ...await original<typeof import("@/domains/pilot/venue-settings/time-zones")>(), deviceTimeZone: () => nav.device }));

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { hourLabel, listWords } from "./settings-words";
import { VenueSettingsClient } from "./venue-settings-client";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const API = "/api/pilot/setup/venue-settings", capabilities = { receive: true, correct: true, service: true, count: true, collection: false };
const place = (n: number, venueName: string) => ({ kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(n), venueName, capabilities });
const empty = { version: 1, businessId: id(1), venueId: id(2), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: true, recordedCurrencies: [] as string[] | null, accountId: id(90) };
const at = "2026-12-22T18:42:00.000000Z";

let contexts: unknown[], stored: Record<string, unknown>, onSave: (body: Record<string, unknown>) => Response, readFails: boolean;
const saves: Record<string, unknown>[] = [];
const roots: Root[] = [];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  saves.length = 0;
  nav.query = "";
  nav.replace.mockReset();
  contexts = [place(2, "Dining room")];
  stored = empty;
  readFails = false;
  onSave = (body) => {
    const settings = body.settings as object;
    stored = { ...stored, ...settings, settingsVersion: Number(body.expectedVersion) + 1, updatedAt: at };
    return Response.json({ version: 1, kind: "venue_settings", businessId: id(1), venueId: id(2), settingsVersion: Number(body.expectedVersion) + 1, ...settings, outcome: "saved", replayed: false });
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { const body = JSON.parse(String(init.body)); saves.push(body); return onSave(body); }
    if (readFails) throw new TypeError("offline");
    return url === "/api/pilot/workspaces" ? Response.json({ contexts }) : url.startsWith(`${API}?`) ? Response.json(stored) : Response.json({}, { status: 500 });
  }));
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); await new Promise((done) => setTimeout(done, 0)); });
async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<VenueSettingsClient />));
  await settle();
  return container;
}
const field = (page: Element, label: string) => [...page.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))!.querySelector("select")!;
const button = (page: Element, text: string) => [...page.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text))!;
const press = async (page: Element, text: string) => { await act(async () => button(page, text).click()); await settle(); };
async function choose(page: Element, label: string, value: string) {
  await act(async () => { const select = field(page, label); select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
}
describe("venue settings screen", () => {
  it("shows staff what is not set, in words, with nothing to change", async () => {
    stored = { ...empty, canEdit: false, recordedCurrencies: null };
    const page = await mount();
    expect([...page.querySelectorAll("dd")].map((item) => item.textContent)).toEqual(["Not set", "Not set", "Not set"]);
    expect(page.textContent).toContain("Only the restaurant’s owner can change these.");
    expect(page.querySelector("select, button")).toBeNull();
  });

  it("saves only after the owner checks each change, and says when it is saved", async () => {
    const page = await mount();
    expect(field(page, "Currency").value).toBe("");
    expect(button(page, "Check changes").disabled).toBe(true);
    await choose(page, "Time zone", "Europe/Paris");
    await choose(page, "Business day starts at", "0");
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    expect(saves).toHaveLength(0);
    expect(page.textContent).toContain("Not set becomes Paris, Europe");
    expect(page.textContent).toContain("Not set becomes Euro (EUR)");
    expect(document.activeElement?.textContent).toContain("Check the changes");
    await press(page, "Save these settings");
    expect(saves).toEqual([{ requestKey: expect.any(String), businessId: id(1), venueId: id(2), expectedVersion: 0, settings: { timeZone: "Europe/Paris", dayStartHour: 0, currency: "EUR" } }]);
    expect(page.querySelector("[role=status]")?.textContent).toBe("Saved.");
    expect(field(page, "Time zone").value).toBe("Europe/Paris");
    expect(button(page, "Check changes").disabled).toBe(true);
  });

  it("only suggests the device's time zone: a person takes it, then checks and saves", async () => {
    let page = await mount();
    expect(page.textContent).toContain("This device is set to Lisbon, Europe. Is the venue there too?");
    expect(field(page, "Time zone").value).toBe("");
    await press(page, "Use Lisbon, Europe");
    expect(field(page, "Time zone").value).toBe("Europe/Lisbon");
    expect(saves).toHaveLength(0);
    nav.device = null;
    page = await mount();
    nav.device = "Europe/Lisbon";
    expect(page.textContent).not.toContain("This device is set to");
  });

  it("shows what is stored now when the save is stale, keeps the choices, and saves from the new version", async () => {
    const page = await mount();
    await choose(page, "Currency", "GBP");
    await press(page, "Check changes");
    const save = onSave;
    onSave = () => {
      stored = { ...empty, settingsVersion: 4, dayStartHour: 6, currency: "EUR", updatedAt: at };
      return Response.json({ code: "VENUE_SETTINGS_STALE", message: "These settings changed after you opened them. Nothing you entered was saved." }, { status: 409 });
    };
    await press(page, "Save these settings");
    expect(page.querySelector("[role=alert]")?.textContent).toContain("Nothing you entered was saved.");
    expect([...page.querySelectorAll("dd")].map((item) => item.textContent)).toEqual(["Not set", hourLabel(6), "Euro (EUR)"]);
    expect(field(page, "Currency").value).toBe("GBP");
    onSave = save;
    // The other person's hour stays; only this person's own choice is up for another check.
    expect(field(page, "Business day starts at").value).toBe("6");
    await press(page, "Check changes");
    expect([...page.querySelectorAll("dd")].map((item) => item.textContent)).toEqual(["Euro (EUR) becomes British pound (GBP)"]);
    await press(page, "Save these settings");
    expect(saves[1]).toMatchObject({ expectedVersion: 4, settings: { timeZone: null, dayStartHour: 6, currency: "GBP" } });
    expect(saves[1].requestKey).not.toBe(saves[0].requestKey);
  });

  it("says which currency is in use and does not offer another", async () => {
    stored = { ...empty, recordedCurrencies: ["USD"] };
    const page = await mount();
    expect(page.textContent).toContain("already recorded in USD, so only USD can be chosen.");
    expect([...field(page, "Currency").options].filter((option) => !option.disabled).map((option) => option.value)).toEqual(["", "USD"]);
  });

  it("explains a currency refused by the server", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    onSave = () => {
      stored = { ...empty, recordedCurrencies: ["USD"] };
      return Response.json({ code: "VENUE_CURRENCY_IN_USE", message: "The currency can't change." }, { status: 409 });
    };
    await press(page, "Save these settings");
    expect(page.querySelector("[role=alert]")?.textContent).toBe("The currency can't change.");
    expect(page.textContent).toContain("so only USD can be chosen.");
  });

  it("resends the same request after a lost answer", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    await press(page, "Check changes");
    const save = onSave;
    onSave = () => Response.json({ code: "SETUP_BUSY", message: "Busy." }, { status: 503 });
    await press(page, "Save these settings");
    onSave = save;
    await press(page, "Save these settings");
    expect(saves[1]).toEqual(saves[0]);
  });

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
    expect(requestWorkspaceNavigation("/pilot")).toBe(false);
    await press(page, "Undo my changes");
    await choose(page, "Venue", id(3));
    expect(nav.replace).toHaveBeenCalledWith(`/pilot/setup/venue?businessId=${id(1)}&venueId=${id(3)}`);
  });

  it("keeps the choices when a check on return gets no answer, and drops them when the account changes", async () => {
    const page = await mount();
    await choose(page, "Currency", "EUR");
    readFails = true;
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await settle();
    expect(field(page, "Currency").value).toBe("EUR");
    readFails = false;
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(field(page, "Currency").value).toBe("");
  });

  it("names lists and hours plainly", () => {
    expect(listWords(["USD", "EUR", "GBP"])).toBe("USD, EUR and GBP");
    expect(hourLabel(0, "en-US").replace(/\s/g, " ")).toBe("12:00 AM (midnight)");
  });
});
