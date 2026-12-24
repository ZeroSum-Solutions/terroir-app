import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";

/** What the three venue-settings test files share: the pretend server, the network and the page helpers. */
export const nav = { query: "", replace: vi.fn(), device: "Europe/Lisbon" as string | null };

export type Body = { accountId: string; requestKey: string; businessId: string; venueId: string; expectedVersion: number; settings: Record<string, unknown> };
type Room = Record<string, unknown> & { settingsVersion: number };
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const API = "/api/pilot/setup/venue-settings", capabilities = { receive: true, correct: true, service: true, count: true, collection: false };
export const place = (n: number, venueName: string) => ({ kind: "business", tenantId: id(1), tenantName: "Synthetic Bistro", venueId: id(n), venueName, capabilities });
export const at = "2026-12-22T18:42:00.000000Z", UNKNOWN = "We don’t know if this was saved", CHECK = "Check what is saved now", UNSURE = "We couldn’t confirm that save. Look at what is saved now.";
export const refusal = (code: string, message: string, status = 409) => Response.json({ code, message }, { status });

type Answer = (body: Body, signal?: AbortSignal | null) => Response | Promise<Response>;
type Read = (answer: () => Response) => Response | Promise<Response>;
/** The pretend world. A test changes it here, because an importing file cannot assign to another file's variable. */
export const s = {
  people: 90,
  contexts: [] as unknown[],
  rooms: new Map<string, Room>(),
  account: "",
  readFails: false,
  receipts: new Map<string, object>(),
  saves: [] as Body[],
  /** What the network does to a save, and to a read, after the server has handled it. */
  onSave: undefined as unknown as Answer,
  onRead: undefined as unknown as Read,
  onList: undefined as unknown as Read,
};
const roots: Root[] = [];

export const room = (n = 2) => s.rooms.get(id(n))!;
export const put = (change: object, n = 2) => s.rooms.set(id(n), { ...room(n), ...change });
/** The server's own rules: a key is answered once and then repeated, and a save names the version it was made from. */
export function commit(body: Body): Response {
  if (body.accountId !== s.account) return refusal("ACCOUNT_CHANGED", "Someone else is signed in on this device now, so nothing was saved.");
  const earlier = s.receipts.get(body.requestKey);
  if (earlier) return Response.json({ ...earlier, replayed: true });
  const now = s.rooms.get(body.venueId)!;
  if (now.settingsVersion !== body.expectedVersion) return refusal("VENUE_SETTINGS_STALE", "These settings changed after you opened them. Nothing you entered was saved.");
  s.rooms.set(body.venueId, { ...now, ...body.settings, settingsVersion: now.settingsVersion + 1, updatedAt: at });
  const receipt = { version: 1, kind: "venue_settings", businessId: body.businessId, venueId: body.venueId, settingsVersion: now.settingsVersion + 1, ...body.settings, outcome: "saved", replayed: false };
  s.receipts.set(body.requestKey, receipt);
  return Response.json(receipt);
}

export const leave = async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; };

export function installHooks() {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    sessionStorage.clear();
    Object.assign(nav, { query: "", device: "Europe/Lisbon" });
    nav.replace.mockReset();
    s.contexts = [place(2, "Dining room")];
    s.account = id(s.people += 10);
    s.readFails = false;
    s.receipts = new Map();
    s.saves = [];
    s.rooms = new Map([2, 3].map((n) => [id(n), { version: 1, businessId: id(1), venueId: id(n), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: true, recordedCurrencies: [] }]));
    s.onSave = commit;
    s.onRead = s.onList = (answer) => answer();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { const body = JSON.parse(String(init.body)) as Body; s.saves.push(body); return s.onSave(body, init.signal); }
      if (s.readFails) throw new TypeError("offline");
      if (url === "/api/pilot/workspaces") return s.onList(() => Response.json({ accountId: s.account, contexts: s.contexts }));
      const venueId = new URL(url, "http://local.test").searchParams.get("venueId")!;
      return url.startsWith(`${API}?`) ? s.onRead(() => Response.json({ ...s.rooms.get(venueId), accountId: s.account })) : Response.json({}, { status: 500 });
    }));
  });
  afterEach(async () => {
    await leave();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

export const settle = () => act(async () => { for (let turn = 0; turn < 4; turn += 1) await new Promise((done) => setTimeout(done, 0)); });
/** The page is loaded here, after a test file has put its mocks in place. */
export async function mount() {
  const { VenueSettingsClient } = await import("./venue-settings-client");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(createElement(VenueSettingsClient)));
  await settle();
  return Object.assign(container, { again: async () => { await act(async () => root.render(createElement(VenueSettingsClient))); await settle(); } });
}
export const field = (page: Element, label: string) => [...page.querySelectorAll("label")].find((item) => item.textContent?.startsWith(label))!.querySelector("select")!;
export const find = (page: Element, text: string) => [...page.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text));
export const press = async (page: Element, text: string) => { await act(async () => find(page, text)!.click()); await settle(); };
export const alert = (page: Element) => page.querySelector("[role=alert]")?.textContent;
export const status = (page: Element) => page.querySelector("[role=status]")?.textContent;
/** What someone looking at the page can read: nothing inside a hidden part. */
export const visible = (page: Element) => { const copy = page.cloneNode(true) as Element; copy.querySelectorAll("[hidden]").forEach((part) => part.remove()); return copy; };
export const out = (part: Element) => part.closest("[hidden][inert]") !== null;
export const shown = (page: Element) => [...page.querySelectorAll("dd")].map((item) => item.textContent);
export const returnToTab = async (reason?: string) => {
  await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason } })); });
  await settle();
};
export async function choose(page: Element, label: string, value: string) {
  await act(async () => { const select = field(page, label); select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
}
/** Chooses a currency and saves it, the way the network answers now. */
export async function saveCurrency(page: Element, code: string) {
  await choose(page, "Currency", code);
  await press(page, "Check changes");
  await press(page, "Save these settings");
}
/** Whether the tab may close without the browser asking. */
export const closing = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
export function later<T>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((done) => { open = done; });
  return { promise, open: async (value: T) => { await act(async () => open(value)); await settle(); } };
}
