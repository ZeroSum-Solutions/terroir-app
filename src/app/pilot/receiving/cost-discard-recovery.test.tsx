import { act, useEffect, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preparePendingReceipt } from "./pending-receipt";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { useReceiving } from "./use-receiving";
import { privateCostRecordSchema, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { actorUserId: id(1), businessId: id(2), venueId: id(3), businessName: "Business", venueName: "Venue", role: "owner" };
const partition = { actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId };
const candidate = { approvalId: id(4), packageId: id(5), producerName: "Producer", wineName: "Wine", vintageKind: "unknown" as const, vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "wine" };
const event = { preventDefault() {} } as FormEvent<HTMLFormElement>;
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
let value: ReturnType<typeof useReceiving>, root: Root | null, key = 30;
let record: PrivateCostRecord | null, allowed: boolean, stock: Record<string, unknown>[];
/** Every private record by its id. `record` is the one written last. */
let records: Map<string, PrivateCostRecord>;
const keep = (next: unknown) => { record = privateCostRecordSchema.parse(next); records.set(record.id, record); };
/** What the network does to the next stock request, and to the answer of the next discard. */
let stockRequest: "arrives" | "lost" | "answer lost", discardAnswer: "arrives" | "lost";

const show = (next: ReturnType<typeof useReceiving>) => { value = next; };
function Harness({ onValue = show }: { onValue?: typeof show }) { const receiving = useReceiving({ businessId: scope.businessId, venueId: scope.venueId }); useEffect(() => { onValue(receiving); }); return null; }
async function mount() { const host = document.createElement("div"); document.body.append(host); root = createRoot(host); await act(async () => root!.render(<Harness />)); await settle(); }
async function unmount() { if (root) await act(async () => root!.unmount()); root = null; }
async function reload() { await unmount(); await mount(); }
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); }

/** The parts of the server that matter here: a discard frees the key, and is refused once the receipt is in stock. */
async function server(raw: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = new URL(String(raw), "http://localhost").pathname, body = init?.body ? JSON.parse(String(init.body)) : null;
  if (path.endsWith("/workspaces")) return response({ contexts: [] });
  if (path.endsWith("/catalog")) return response({ scope });
  if (path.endsWith("/cost-permission")) return response({ scope: partition, canEnterAndViewCost: allowed });
  if (path.endsWith("/lookup")) return response({ scope, result: { kind: "exact", confirmable: true, candidate } });
  if (path.endsWith("/cost-draft")) {
    if (!allowed) return response({ message: "Denied" }, 403);
    if (!body) { const wanted = new URL(String(raw), "http://localhost").searchParams.get("id");
      return response({ scope: partition, record: (wanted ? records.get(wanted) : [...records.values()].find(item => ["draft", "prepared"].includes(item.state))) ?? null }); }
    const saved = records.get(body.id), revision = (saved?.revision ?? 0) + 1;
    if (body.expectedRevision !== revision - 1 || saved?.state === "abandoned") return response({ code: "conflict", message: "Conflict" }, 409);
    if (body.action === "save") keep({ version: 1, id: body.id, revision, state: "draft", scope: partition, draft: body.draft, submission: null });
    if (body.action === "prepare") keep({ ...saved, revision, state: "prepared", submission: body.submission });
    if (body.action === "abandon") {
      if (saved!.state === "recorded") return response({ code: "stock_operation_conflict", message: "Conflict" }, 409);
      keep({ ...saved, revision, state: "abandoned", submission: null });
      if (discardAnswer === "lost") throw new Error("lost answer");
    }
    return response({ scope: partition, record });
  }
  if (path === "/api/pilot/receiving") {
    if (stockRequest === "lost") throw new Error("never arrived");
    const reserved = [...records.values()].find(item => ["prepared", "recorded"].includes(item.state) && item.submission?.operationKey === body.operationKey);
    if (body.costRecord?.id !== reserved?.id) return response({ code: "stock_operation_conflict", message: "Conflict" }, 409);
    if (!stock.some(item => item.operationKey === body.operationKey)) stock.push(body);
    if (reserved) keep({ ...reserved, state: "recorded" });
    if (stockRequest === "answer lost") throw new Error("lost answer");
    return response({ scope, status: "committed", canonicalSubmission: JSON.stringify(receiptSubmissionSchema.parse(body)), receipt: { operationKey: body.operationKey, receiptId: id(20), committedAt: "2026-10-14T00:00:00Z" }, balance: null });
  }
  return response({}, 503);
}
const stored = (part: string) => { const name = Object.keys(localStorage).find(item => item.includes(part)); return name ? localStorage.getItem(name) : null; };
const pointer = () => stored("private-record");
const keptRow = () => JSON.parse(stored(":delivery:")!).rows[0];
/** Six bottles at $20, confirmed and not sent yet. */
async function enterSix() {
  await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
  await act(async () => value.setPackageCount("6")); await act(async () => value.setSourceRef("Invoice"));
  await act(async () => value.delivery.edit({ planned: "6", arrived: "6", excluded: "0" })); await act(async () => value.delivery.confirm());
  await act(async () => value.cost.enable()); await act(async () => value.cost.setAmount("20.00")); await act(async () => value.cost.setConfirmed(true));
}
/** The same, prepared, whose stock request went out as `sent`. */
async function prepareSix(sent: typeof stockRequest) { await enterSix(); await sendSix(sent); }
async function sendSix(sent: typeof stockRequest) {
  stockRequest = sent; await act(async () => value.confirm(event)); stockRequest = "arrives";
  expect(value.delivery.row?.status).toBe("prepared"); expect(record?.state).toBe(sent === "lost" ? "prepared" : "recorded"); expect(pointer()).not.toBeNull();
}
async function loseDiscardAnswer() { await prepareSix("lost"); await loseAnswer(); }
async function loseAnswer() {
  discardAnswer = "lost"; await act(async () => { await value.cost.abandon(); }); discardAnswer = "arrives";
  expect(record?.state).toBe("abandoned"); expect(keptRow().status).toBe("prepared"); expect(pointer()).not.toBeNull();
}
const tryAgain = async () => { let ok = false; await act(async () => { ok = await value.cost.retryRetention(); }); await settle(); return ok; };
/** Nothing is sent until the numbers are confirmed again, and a cost can be added first. */
async function expectFreshReview() {
  await act(async () => value.confirm(event)); expect(stock).toEqual([]);
  expect(keptRow()).toMatchObject({ status: "review", submission: null, confirmedRevision: null, accepted: "6" }); expect(pointer()).toBeNull();
  expect(value.delivery.row).toMatchObject({ status: "review", confirmedRevision: null }); expect(value.pending).toBeNull(); expect(value.recoveryBlocked).toBe(false);
  expect(value).toMatchObject({ packageCount: "6", sourceRef: "Invoice" });
  await act(async () => value.delivery.confirm()); await act(async () => value.cost.enable()); await act(async () => value.cost.setAmount("20.00")); await act(async () => value.cost.setConfirmed(true));
  await act(async () => value.confirm(event)); expect(stock).toHaveLength(1); expect(stock[0]).toMatchObject({ packageCount: 6, cost: { costMinor: "2000", currency: "USD" } });
  expect(value.recorded?.receipt.receiptId).toBe(id(20)); expect(pointer()).toBeNull();
}
/** Undone after each test too: a storage spy left by a failed test would fail every test after it. */
let spies: { mockRestore(): void }[] = [];
const restoreStorage = () => { spies.forEach(spy => spy.mockRestore()); spies = []; };
/** The browser refuses one kind of write until the returned function runs. */
function refuse(method: "setItem" | "removeItem", part: string) {
  const real = localStorage[method].bind(localStorage) as (...args: string[]) => void;
  spies.push(vi.spyOn(localStorage, method).mockImplementation((...args: string[]) => { if (args[0].includes(part)) throw new Error("quota"); real(...args); }));
  return restoreStorage;
}
/** The page dies after its next write: every later write is lost with it. Answers how many were kept. */
function dieAfterOneWrite() {
  let writes = 0; const set = localStorage.setItem.bind(localStorage), remove = localStorage.removeItem.bind(localStorage);
  const once = (name: string, write: () => void) => { if (writes) return; const old = localStorage.getItem(name); write(); if (localStorage.getItem(name) !== old) writes++; };
  spies = [vi.spyOn(localStorage, "setItem").mockImplementation((name, data) => once(name, () => set(name, data))), vi.spyOn(localStorage, "removeItem").mockImplementation(name => once(name, () => remove(name)))];
  return () => writes;
}
/** A second window of the same person on this device. The first one stays in `value`. */
async function openSecond() {
  const seen = {} as { value: ReturnType<typeof useReceiving> }, second = createRoot(document.createElement("div"));
  extra.push(second); await act(async () => second.render(<Harness onValue={next => { seen.value = next; }} />)); await settle(); return seen;
}
const extra: Root[] = [];
async function closeAll() { for (const item of extra.splice(0)) await act(async () => item.unmount()); await unmount(); }
/** The server answers at once, but every answer to a check of a cost arrives only when the returned function runs. */
function delayCostChecks() {
  let arrive = () => {}, asked = 0; const wait = new Promise<void>(resolve => { arrive = resolve; });
  vi.mocked(fetch).mockImplementation(async (raw, init) => { const answer = await server(raw, init); if (String(raw).includes("/cost-draft") && !init?.body) { asked++; await wait; } return answer; });
  return { asked: () => asked, arrive: async () => { await act(async () => arrive()); await settle(); } };
}
const ways = [["a reload", reload], ["trying again", tryAgain]] as const;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear(); record = null; allowed = true; stock = []; records = new Map(); stockRequest = "arrives"; discardAnswer = "arrives"; key = 30;
  vi.stubGlobal("crypto", { randomUUID: () => id(key++) }); vi.stubGlobal("fetch", vi.fn(server));
});
afterEach(async () => { restoreStorage(); await closeAll(); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a cost discard whose answer was lost", () => {
  it.each(ways)("asks for the numbers again after %s, and sends nothing without them", async (_name, recover) => {
    await loseDiscardAnswer(); await recover(); await expectFreshReview();
  });
  it("asks for the numbers again when the first check after a reload was cut short by leaving the tab", async () => {
    await loseDiscardAnswer(); await unmount();
    let answer: () => void = () => {}, held = false;
    vi.mocked(fetch).mockImplementation(async (raw, init) => { if (!held && String(raw).includes("/cost-draft")) { held = true; await new Promise<void>(resolve => { answer = resolve; }); } return server(raw, init); });
    await mount(); expect(held).toBe(true); expect(keptRow().status).toBe("prepared");
    await act(async () => requestPilotVisibilityCheck());
    await settle(); await act(async () => answer()); await settle(); await expectFreshReview();
  });
  it.each(ways)("comes back to the review when the page dies between the two saves of %s", async (_name, recover) => {
    await loseDiscardAnswer();
    const writes = dieAfterOneWrite();
    await recover(); await unmount(); restoreStorage();
    expect(writes()).toBe(1); expect(keptRow().status).toBe("review"); expect(pointer()).not.toBeNull();
    await mount(); await expectFreshReview();
  });
  it.each(ways.flatMap(([name, recover]) => [["row", name, recover, "setItem", ":delivery:"], ["pointer", name, recover, "removeItem", "private-record"]] as const))("sends nothing while the browser can’t keep the %s change of %s", async (what, _name, recover, method, part) => {
    await loseDiscardAnswer(); const allow = refuse(method, part);
    await recover(); expect(pointer()).not.toBeNull(); expect(keptRow().status).toBe(what === "row" ? "prepared" : "review");
    expect(value.recoveryBlocked).toBe(true); await act(async () => value.confirm(event)); expect(stock).toEqual([]);
    allow(); await reload(); await expectFreshReview();
  });
  it.each([["row", "setItem", ":delivery:"], ["pointer", "removeItem", "private-record"]] as const)("goes on without a reload once the browser keeps the %s change", async (_what, method, part) => {
    await loseDiscardAnswer(); const allow = refuse(method, part); expect(await tryAgain()).toBe(false); allow();
    if (value.delivery.blocked) await act(async () => { value.delivery.retryRetention(); });
    await settle(); expect(await tryAgain()).toBe(true); await expectFreshReview();
  });
  it("leaves the row alone when another tab already opened it, and sends nothing from the old tab", async () => {
    await loseDiscardAnswer(); const oldTab = root!; let old = value;
    await act(async () => oldTab.render(<Harness onValue={next => { old = next; }} />));
    await mount(); expect(keptRow().status).toBe("review"); await act(async () => value.delivery.confirm()); const kept = stored(":delivery:");
    await act(async () => { expect(await old.cost.retryRetention()).toBe(false); }); await settle();
    expect(stored(":delivery:")).toBe(kept); expect(old.recoveryBlocked).toBe(true);
    await act(async () => old.confirm(event)); expect(stock).toEqual([]); expect(stored(":delivery:")).toBe(kept);
    await act(async () => oldTab.unmount());
  });
  it.each(ways)("still settles a receipt that did reach stock as recorded after %s", async (_name, recover) => {
    await prepareSix("answer lost"); await act(async () => { expect(await value.cost.abandon()).toBe(false); });
    expect(record?.state).toBe("recorded"); await recover();
    expect(keptRow().status).toBe("prepared"); expect(value.pending?.submission).toMatchObject({ costRecord: { id: record!.id } }); expect(pointer()).not.toBeNull();
    await act(async () => value.confirm(event));
    expect(stock).toHaveLength(1); expect(stock[0]).toMatchObject({ packageCount: 6, cost: { costMinor: "2000" } });
    expect(value.recorded?.receipt.receiptId).toBe(id(20)); expect(keptRow().status).toBe("recorded"); expect(pointer()).toBeNull();
  });
  it("keeps a row as it was sent when a copy without a cost already went out under its key", async () => {
    await loseDiscardAnswer(); const submission = keptRow().submission; await unmount();
    expect(preparePendingReceipt(scope, candidate, submission)).not.toBeNull(); stock.push(submission);
    await mount(); expect(keptRow().status).toBe("prepared"); expect(value.recoveryBlocked).toBe(false);
    await act(async () => value.confirm(event)); expect(stock).toHaveLength(1); expect(keptRow().status).toBe("recorded");
  });
  it.each(ways)("sends nothing after %s without access to costs, and asks for the numbers once access is back", async (_name, recover) => {
    await loseDiscardAnswer(); allowed = false; await recover();
    await act(async () => value.confirm(event)); expect(stock).toEqual([]); expect(keptRow().status).toBe("prepared"); expect(pointer()).not.toBeNull();
    allowed = true; await reload(); await expectFreshReview();
  });
});

describe("a cost discard whose answer arrives", () => {
  const discard = async () => { let ok = true; await act(async () => { ok = await value.cost.abandon(); }); await settle(); expect(record?.state).toBe("abandoned"); return ok; };
  it("asks for the numbers again after a reload when the browser couldn’t keep the opened row", async () => {
    await prepareSix("lost"); const allow = refuse("setItem", ":delivery:"); const ok = await discard(), left = pointer(), told = value.notice, blocked = value.recoveryBlocked;
    await act(async () => value.confirm(event)); expect(stock).toEqual([]);
    allow(); await reload(); await expectFreshReview();
    expect(ok).toBe(false); expect(left).not.toBeNull(); expect(blocked).toBe(true);
    expect(told).toBe("The unsent cost was discarded, but this browser couldn’t open its row for changes again. Finish discarding before you go on.");
  });
  it("asks for the numbers again when the page dies between the two saves", async () => {
    await prepareSix("lost"); const writes = dieAfterOneWrite(); await discard(); await unmount(); restoreStorage(); expect(writes()).toBe(1);
    await mount(); await expectFreshReview();
  });
  it("stays unfinished when the person tries again while the browser still can’t keep the opened row", async () => {
    await prepareSix("lost"); const allow = refuse("setItem", ":delivery:"); await discard();
    expect(await tryAgain()).toBe(false); expect(pointer()).not.toBeNull(); expect(keptRow().status).toBe("prepared");
    allow(); await reload(); await expectFreshReview();
  });
  it("goes on without a reload once the browser keeps the opened row", async () => {
    await prepareSix("lost"); const allow = refuse("setItem", ":delivery:"); expect(await discard()).toBe(false); allow();
    await act(async () => { value.delivery.retryRetention(); }); await settle(); expect(await tryAgain()).toBe(true); expect(value.notice).toBe("The unsent cost was discarded."); await expectFreshReview();
  });
});

describe("a cost discard with a second window open", () => {
  const checks = [
    ["first check", async () => { const late = delayCostChecks(); await openSecond(); return late; }],
    ["check on coming back to the page", async () => { const late = delayCostChecks(); await openSecond(); await act(async () => requestPilotVisibilityCheck()); await settle(); expect(late.asked()).toBe(2); return late; }],
    ["try at keeping the cost", async () => { const other = await openSecond(), late = delayCostChecks(); await act(async () => { void other.value.cost.retryRetention(); }); await settle(); return late; }],
  ] as const;
  it.each(checks)("keeps the cost added after the discard when the other window’s %s is answered late", async (_name, ask) => {
    await prepareSix("lost"); const first = record!.id, late = await ask(); expect(late.asked()).toBeGreaterThan(0);
    await act(async () => { expect(await value.cost.abandon()).toBe(true); });
    await act(async () => value.delivery.confirm()); await act(async () => value.cost.enable()); await act(async () => value.cost.setAmount("20.00")); await act(async () => value.cost.setConfirmed(true));
    await sendSix("answer lost"); const second = record!.id, kept = pointer(); expect(second).not.toBe(first); expect(JSON.parse(kept!).id).toBe(second);
    await late.arrive(); expect(pointer()).toBe(kept);
    await closeAll(); vi.mocked(fetch).mockImplementation(server); await mount();
    expect(keptRow().status).toBe("prepared"); expect(value.pending?.submission).toMatchObject({ costRecord: { id: second } });
    await act(async () => value.confirm(event)); expect(stock).toHaveLength(1); expect(keptRow().status).toBe("recorded"); expect(pointer()).toBeNull();
  });
  it("keeps the row as it was sent when a copy without a cost went out in another window", async () => {
    await loseDiscardAnswer(); const submission = keptRow().submission;
    expect(preparePendingReceipt(scope, candidate, submission)).not.toBeNull(); stock.push(submission);
    await tryAgain(); expect(keptRow().status).toBe("prepared");
    await reload(); expect(value.delivery.blocked).toBe(false); expect(value.recoveryBlocked).toBe(false);
    await act(async () => value.confirm(event)); expect(stock).toHaveLength(1); expect(keptRow().status).toBe("recorded");
  });
  it("changes nothing while the browser can’t say whether a copy without a cost went out", async () => {
    await loseDiscardAnswer(); const submission = keptRow().submission; await unmount();
    expect(preparePendingReceipt(scope, candidate, submission)).not.toBeNull(); stock.push(submission);
    const read = sessionStorage.getItem.bind(sessionStorage);
    spies.push(vi.spyOn(sessionStorage, "getItem").mockImplementation(name => { if (name.includes("pending-receipt")) throw new Error("unreadable"); return read(name); }));
    await mount(); expect(keptRow().status).toBe("prepared"); expect(pointer()).not.toBeNull(); expect(value.recoveryBlocked).toBe(true);
    restoreStorage(); await reload(); expect(value.delivery.blocked).toBe(false); expect(value.recoveryBlocked).toBe(false);
    await act(async () => value.confirm(event)); expect(stock).toHaveLength(1); expect(keptRow().status).toBe("recorded");
  });
  it("keeps the pointer when this window still shows the row in review but the kept row was sent", async () => {
    await enterSix(); const other = await openSecond(); expect(other.value.cost.record?.state).toBe("draft"); expect(other.value.delivery.row?.status).toBe("review");
    await sendSix("lost"); await loseAnswer();
    await act(async () => { expect(await other.value.cost.retryRetention()).toBe(false); }); await settle();
    expect(keptRow().status).toBe("prepared"); expect(pointer()).not.toBeNull(); expect(other.value.recoveryBlocked).toBe(true);
    await closeAll(); await mount(); await expectFreshReview();
  });
});
