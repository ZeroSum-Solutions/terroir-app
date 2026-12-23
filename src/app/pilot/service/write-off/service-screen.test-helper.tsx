import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import { bottle, id, scope, secondBottle } from "@/domains/custody/fixtures.test-helper";
import { historyFixture } from "@/domains/custody/bottle-history.test-helper";
import type { BottleHistoryEvent } from "@/domains/custody/bottle-history";
import { canonicalServicePayload, previewServiceCommand, type PhysicalBottle } from "@/domains/custody/physical-command";
import { canonicalPhysicalRequest, physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";
import { canonicalDisposalPayload, canonicalPourCompPayload, previewDisposalCommand, type PourCompCommand } from "@/domains/custody/write-off";
import { ServiceClient } from "../service-client";
import { VenueAccessProvider } from "../venue-access";

export const sealed: PhysicalBottle = { ...secondBottle, status: "sealed", remainingMl: secondBottle.capturedCapacityMl };
/** Requests so far, so a test can wait until the screen has stopped asking instead of for a fixed time. */
const calls = { count: 0 };
export type Reply = "ok" | "lost" | "never-arrived" | { code: string; status?: number };
type Held = "materialize" | "service" | "comp" | "write_off" | "stock";
class Refused extends Error { constructor(readonly code: string) { super(code); } }
/**
 * The database's part, as strict as the real one: one stock, one record per operation key and exactly that request,
 * one comp per pour, and only for a recorded pour of that bottle and amount that wasn't undone.
 */
export function server(replies: Reply[] = []) {
  const stock = new Map<string, PhysicalBottle>([[bottle.bottleId, bottle], [sealed.bottleId, sealed]]);
  const receipts = new Map<string, { canonical: string; receipt: object }>(), sent: PhysicalRequest[] = [], bodies: string[] = [], events: BottleHistoryEvent[] = [], comps: PourCompCommand[] = [];
  const live = { lots: [] as { lotId: string; packageCount: number; materializedCount: number }[], failStock: false, counted: false, service: true, actorUserId: id(90) };
  const waiting: { kind: Held; promise: Promise<void> }[] = [];
  calls.count = 0;
  /** The next answer of this kind waits, after the server has done its part. */
  const hold = (kind: Held) => { let release!: () => void; waiting.push({ kind, promise: new Promise<void>(done => { release = done; }) }); return release; };
  const held = async (kind: Held) => { const at = waiting.findIndex(item => item.kind === kind); if (at >= 0) await waiting.splice(at, 1)[0].promise; };
  const identity = (row: PhysicalBottle) => ({ wineId: row.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: row.capturedCapacityMl });
  const undone = (event: BottleHistoryEvent) => events.some(row => row.reversesEventId === event.eventId);
  function commit(request: PhysicalRequest): object {
    const base = { version: 1, ...scope, operationKey: request.operationKey }, eventId = id(300 + receipts.size);
    if (request.action === "comp") {
      const { command } = request, pour = events.find(event => event.eventId === command.pourEventId);
      if (!pour || pour.kind !== "pour" || pour.bottleId !== command.bottleId || pour.before.remainingMl - pour.after.remainingMl !== command.amountMl) throw new Refused("POUR_COMP_UNAVAILABLE");
      if (undone(pour)) throw new Refused("POUR_COMP_UNDONE");
      if (comps.some(item => item.pourEventId === command.pourEventId)) throw new Refused("POUR_COMP_EXISTS");
      comps.push(command);
      return { ...base, kind: "pour_comp", canonicalPayload: canonicalPourCompPayload(command), compId: eventId, pourEventId: command.pourEventId, stockEffect: "none" };
    }
    if (request.action === "materialize") {
      const lot = live.lots.find(row => row.lotId === request.command.lotId);
      if (!lot || lot.packageCount < 1 || lot.packageCount > 1000) throw new Refused("PHYSICAL_LOT_UNAVAILABLE");
      lot.materializedCount = lot.packageCount;
      return { ...base, kind: "physical_materialize", lotId: lot.lotId, bottleIds: Array.from({ length: lot.packageCount }, (_, at) => id(5000 + at)) };
    }
    if (request.action !== "service" && request.action !== "write_off") throw new Error("fixture");
    const { command } = request, before = stock.get(command.bottleId)!;
    if (before.stateVersion !== command.expectedVersion || before.remainingMl !== command.expectedRemainingMl) throw new Refused("PHYSICAL_STALE_STATE");
    const original = "reversalOfOperationKey" in command ? events.find(event => event.operationKey === command.reversalOfOperationKey) : null;
    if (original === undefined || original && (undone(original) || live.counted && original.before.status === "sealed")) throw new Refused("PHYSICAL_REVERSAL_INVALID");
    const postState = request.action === "service" ? previewServiceCommand(request.command, before, scope) : previewDisposalCommand(request.command, before, scope);
    stock.set(before.bottleId, postState);
    const at = `${new Date().toISOString().slice(0, 19)}.${String(receipts.size + 1).padStart(6, "0")}Z`, kind = command.kind === "sell_bottle" ? "pour" : command.kind;
    events.push({ eventId, operationKey: request.operationKey, bottleId: before.bottleId, lotId: before.lotId, custodyLocationId: id(15), actorRef: scope.actorId, kind, occurredAt: at, recordedAt: at,
      before, after: postState, reversesEventId: original?.eventId ?? null });
    return request.action === "service" ? { ...base, kind: "physical_service", canonicalPayload: canonicalServicePayload(request.command), eventId, postState }
      : { ...base, kind: "bottle_disposal", canonicalPayload: canonicalDisposalPayload(request.command), eventId, postState };
  }
  /** As pilot_read_losses adds it up: an entry of the period, unless it was undone, whenever that was. */
  function losses(from: string, to: string) {
    const rows = events.filter(event => !undone(event) && event.occurredAt >= from && event.occurredAt < to).flatMap(event => {
      const request = sent.find(item => item.operationKey === event.operationKey)!, amountMl = event.before.remainingMl - event.after.remainingMl, wholeBottle = event.before.status === "sealed";
      const row = { eventId: event.eventId, bottleId: event.bottleId, occurredAt: event.occurredAt, amountMl, identity: identity(event.before) }, comp = comps.find(item => item.pourEventId === event.eventId);
      if (request.action === "write_off" && request.command.kind === "write_off") return [{ ...row, kind: "write_off", reason: request.command.reason as string | null, note: request.command.note, wholeBottle }];
      if (event.kind === "waste") return [{ ...row, kind: "waste", reason: null, note: null, wholeBottle: false }];
      return comp ? [{ ...row, kind: "comp", reason: comp.reason as string | null, note: comp.note, wholeBottle }] : [];
    });
    const totals = new Map<string, { kind: string; reason: string | null; entries: number; wholeBottles: number; amountMl: number }>();
    for (const row of rows) { const key = `${row.kind}:${row.reason}`, sum = totals.get(key) ?? { kind: row.kind, reason: row.reason, entries: 0, wholeBottles: 0, amountMl: 0 };
      totals.set(key, { ...sum, entries: sum.entries + 1, wholeBottles: sum.wholeBottles + Number(row.wholeBottle), amountMl: sum.amountMl + row.amountMl }); }
    return { version: 1, actorUserId: live.actorUserId, scope, from, to, entryCount: rows.length, totals: [...totals.values()], entries: rows, truncated: false };
  }
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.count++;
    if (init?.method === "POST") {
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body))), reply = replies.shift() ?? "ok", canonical = canonicalPhysicalRequest(request);
      sent.push(request); bodies.push(String(init.body));
      // An answer always takes a moment, so the screen shows "Sending" before it arrives.
      await new Promise(done => setTimeout(done, 8));
      if (reply === "never-arrived") throw new Error("network");
      // Held like any other answer, so a refusal can be the slow one of two.
      if (typeof reply === "object") await held(request.action as Held);
      if (typeof reply === "object") return Response.json({ message: "Refused", ...reply }, { status: reply.status ?? 409 });
      const known = receipts.get(request.operationKey);
      let receipt: object;
      try {
        if (known && known.canonical !== canonical) throw new Refused("PHYSICAL_OPERATION_CONFLICT");
        receipt = { ...known?.receipt ?? commit(request), replayed: !!known };
        if (!known) receipts.set(request.operationKey, { canonical, receipt });
      } catch (error) { if (error instanceof Refused) return Response.json({ code: error.code, message: "Refused" }, { status: 409 }); throw error; }
      await held(request.action as Held);
      if (reply === "lost") throw new Error("lost ack");
      return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonical, receipt });
    }
    const at = new URL(url, "http://localhost"), observation = { startedAt: "2026-10-16T12:00:00.000Z", completedAt: "2026-10-16T12:00:01.000Z", consistency: "multiquery" };
    if (at.pathname === "/api/pilot/workspaces") return Response.json({ contexts: [{ kind: "business", tenantId: scope.tenantId, tenantName: "Business A", venueId: scope.venueId, venueName: "Venue A", capabilities: { receive: true, correct: false, service: live.service, count: false, collection: false } }] });
    if (at.pathname === "/api/pilot/service/losses") return at.searchParams.get("venueId") !== scope.venueId ? new Response("", { status: 403 }) : Response.json(losses(at.searchParams.get("from")!, at.searchParams.get("to")!));
    if (url.startsWith("/api/pilot/physical/history/bottles")) return Response.json({ version: 1, actorUserId: live.actorUserId, scope, after: null, nextAfter: null, observation,
      bottles: [...stock.values()].map(row => ({ bottleId: row.bottleId, lotId: row.lotId, custodyLocationId: id(15), status: row.status, retired: false, identity: identity(row) })).sort((a, b) => a.bottleId < b.bottleId ? -1 : 1) });
    if (url.startsWith("/api/pilot/physical/history")) {
      const chosen = at.searchParams.get("bottleId")!;
      return Response.json(historyFixture({ bottle: stock.get(chosen)!, events: events.filter(event => event.bottleId === chosen) }));
    }
    await held("stock");
    if (live.failStock) return new Response("", { status: 503 });
    const named = at.searchParams.getAll("bottleId");
    return Response.json({ actorUserId: live.actorUserId, scope, context: { businessName: "Business A", venueName: "Venue A" }, lots: live.lots.map(row => ({ ...row, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(15), locationLabel: "Bin A5", packageVolumeMl: bottle.capturedCapacityMl, identity: identity(bottle) })),
      bottles: [...stock.values()].filter(row => row.status !== "closed" || named.includes(row.bottleId)).map(row => ({ bottle: row, custodyLocationId: id(15), locationLabel: "Bin A5", identity: identity(row) })) });
  });
  vi.stubGlobal("fetch", fetch);
  return { sent, bodies, stock, comps, events, live, hold, actions: () => sent.map(request => request.action) };
}
const roots: Root[] = [];
export function startScreens() {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
}
export async function leave() { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; }
export async function endScreens() { await leave(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
/** Lets answers that aren't held arrive, without waiting for the ones that are. */
export const tick = () => act(async () => { for (let turn = 0; turn < 6; turn++) await new Promise(done => setTimeout(done, 5)); });
/** What the browser tells every other tab once something was saved. Until this is called, they haven't heard. */
export const tell = async () => { await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: null })); }); await tick(); };
export const session = async (detail?: object) => { await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail })); }); await tick(); };
/** Moves this device's clock and lets the screen notice. Two minutes and a bit unless told otherwise. */
export const later = async (ms = 121_000) => { const from = Date.now() + ms - performance.now(); vi.spyOn(Date, "now").mockImplementation(() => Math.round(from + performance.now())); await act(async () => { document.dispatchEvent(new Event("visibilitychange")); }); await tick(); };
/** One tab. Mounted twice, two tabs share this device's storage and hear of each other only through `tell`. */
export async function mount({ access = false } = {}) {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
  const client = <ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />;
  await act(async () => root.render(access ? <VenueAccessProvider>{client}</VenueAccessProvider> : client));
  const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button")];
  const find = (text: string) => buttons().find(item => item.textContent?.trim() === text);
  const settle = async () => {
    for (let quiet = 0, seen = "", turns = 0; quiet < 5; turns++) {
      if (turns > 400) throw new Error(`The screen never settled: ${container.textContent}`);
      await act(async () => { await new Promise(done => setTimeout(done, 5)); });
      const now = `${calls.count}:${container.innerHTML}`, busy = /Sending…|Refreshing stock|Marking it as on the house…|Loading/.test(container.textContent ?? "") || !!container.querySelector('[aria-busy="true"]');
      quiet = now === seen && !busy ? quiet + 1 : 0; seen = now;
    }
  };
  const card = (bottleId: string) => container.querySelector<HTMLElement>(`li[data-bottle-id="${bottleId}"]`)!;
  const click = async (text: string) => { const found = find(text); if (!found) throw new Error(`Missing ${text}`); if (found.disabled) throw new Error(`${text} is disabled`); await act(async () => found.click()); };
  const said = () => [...container.querySelectorAll('[role="status"],[role="alert"]')].map(item => item.textContent).join(" | ");
  return { container, find, card, settle, said, text: () => container.textContent!,
    /** Presses without waiting for an answer that a test holds back. */
    tap: async (text: string) => { await click(text); await tick(); },
    press: async (text: string) => { await click(text); await settle(); },
    pressIn: async (bottleId: string, text: string) => { const found = [...card(bottleId).querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text); if (!found) throw new Error(`Missing ${text} on card`); await act(async () => found.click()); await settle(); },
    quick: async (bottleId: string, kind: string) => { await act(async () => container.querySelector<HTMLButtonElement>(`[data-bottle-id="${bottleId}"] [data-bottle-action="${kind}"]`)!.click()); },
    type: async (label: string, value: string) => { const input = [...container.querySelectorAll("form label")].find(item => item.textContent?.startsWith(label))!.querySelector("input")!;
      await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }); } };
}
export type Screen = Awaited<ReturnType<typeof mount>>;
export async function pourFor(screen: Screen, who: string, note = "") {
  await screen.quick(bottle.bottleId, "pour"); await screen.type("Amount poured", "125"); await screen.press(who);
  if (note) await screen.type(who === "Other" ? "What happened?" : "Note", note);
}
export async function undoFirst(screen: Screen, name: string) {
  await screen.press(name); await act(async () => screen.container.querySelector<HTMLInputElement>('[aria-label="Check the undo"] input')!.click()); await screen.press(`Put ${name.includes("sale") ? sealed.capturedCapacityMl : bottle.remainingMl} ml back`);
}
