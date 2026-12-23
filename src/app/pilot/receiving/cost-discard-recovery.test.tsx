import { act, useEffect, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preparePendingReceipt } from "./pending-receipt";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { useReceiving } from "./use-receiving";
import { privateCostRecordSchema, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { saveDeliveryDraft } from "@/domains/pilot/receiving/delivery-storage";
import { importDeliveryList } from "@/domains/pilot/receiving/delivery-import";
import { receiptSubmissionSchema, scopeStorageKey } from "@/domains/pilot/receiving/review-draft";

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
    // The real route answers a discard that was already made with the same record, as long as the revision asked about is the one before it or after it.
    if (body.action === "abandon" && saved?.state === "abandoned" && [body.expectedRevision, body.expectedRevision + 1].includes(saved.revision)) return response({ scope: partition, record: saved });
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
  let arrive = () => {}, asked = 0, delaying = true; const wait = new Promise<void>(resolve => { arrive = resolve; });
  vi.mocked(fetch).mockImplementation(async (raw, init) => { const answer = await server(raw, init); if (delaying && String(raw).includes("/cost-draft") && !init?.body) { asked++; await wait; } return answer; });
  // Checks asked after this one are answered at once: only the ones already out are late.
  return { asked: () => asked, onlyThese: () => { delaying = false; }, arrive: async () => { await act(async () => arrive()); await settle(); } };
}
const UNFINISHED = "The unsent cost was discarded, but this browser couldn’t open its row for changes again. Finish discarding before you go on.";
const CHANGED = "This receipt changed in another window. Reload this page before you go on.";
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
    expect(await tryAgain()).toBe(true); await expectFreshReview();
  });
  it.each([["a reload", async () => {}], ["coming back to the page", async () => requestPilotVisibilityCheck()]] as const)("can be finished on the page when the row wasn’t kept after %s, and isn’t called an access problem", async (_name, then) => {
    await loseDiscardAnswer(); const allow = refuse("setItem", ":delivery:"); await unmount();
    const late = delayCostChecks(); await mount(); await act(then); await settle(); await late.arrive();
    expect(value.accessSuspended).toBe(false); expect(value.cost.verification).toBe("verified"); expect(value.notice).toBe(UNFINISHED); expect(keptRow().status).toBe("prepared"); expect(pointer()).not.toBeNull();
    allow(); expect(await tryAgain()).toBe(true); await expectFreshReview();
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
    expect(told).toBe(UNFINISHED);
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
    await prepareSix("lost"); const allow = refuse("setItem", ":delivery:"); expect(await discard()).toBe(false);
    expect(value.cost).toMatchObject({ record: { state: "abandoned" }, boundPending: false, hasBoundPending: false }); expect(value.pending).toBeNull(); expect(value.costOpen).toBe(false);
    await act(async () => requestPilotVisibilityCheck()); await settle(); expect(value.accessSuspended).toBe(false); expect(value.notice).toBe(UNFINISHED);
    allow(); expect(await tryAgain()).toBe(true); expect(value.notice).toBe("The unsent cost was discarded."); await expectFreshReview();
  });
});

describe("a cost discard with a second window open", () => {
  const checks = [
    ["first check", async () => { const late = delayCostChecks(); await openSecond(); return late; }],
    ["check on coming back to the page", async () => { const late = delayCostChecks(); await openSecond(); await act(async () => requestPilotVisibilityCheck()); await settle(); expect(late.asked()).toBe(2); return late; }],
    ["try at keeping the cost", async () => { const other = await openSecond(), late = delayCostChecks(); await act(async () => { void other.value.cost.retryRetention(); }); await settle(); return late; }],
  ] as const;
  it.each(checks)("keeps the cost added after the discard when the other window’s %s is answered late", async (_name, ask) => {
    await prepareSix("lost"); const first = record!.id, late = await ask(); expect(late.asked()).toBeGreaterThan(0); late.onlyThese();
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
    await reload(); expect(pointer()).toBeNull(); expect(value.recoveryBlocked).toBe(false); expect(value.pending).toBeNull();
  });
  it("lets go of the cost reference as soon as the copy without a cost is settled, without a reload", async () => {
    await loseDiscardAnswer(); const submission = keptRow().submission;
    expect(preparePendingReceipt(scope, candidate, submission)).not.toBeNull(); stock.push(submission);
    await reload(); expect(pointer()).not.toBeNull();
    await act(async () => value.confirm(event)); expect(keptRow().status).toBe("recorded"); expect(pointer()).toBeNull();
  });
  it("lets go of the cost reference once the delivery list settles the copy without a cost", async () => {
    await loseDiscardAnswer(); const submission = keptRow().submission;
    expect(preparePendingReceipt(scope, candidate, submission)).not.toBeNull(); stock.push(submission);
    await reload(); expect(pointer()).not.toBeNull();
    await act(async () => value.saveList([keptRow().id])); await settle();
    expect(keptRow().status).toBe("recorded"); expect(pointer()).toBeNull(); expect(value.recoveryBlocked).toBe(false);
  });
  it("keeps the cost reference, and says so, when the browser can’t remove it as the copy without a cost is settled", async () => {
    await loseDiscardAnswer(); const submission = keptRow().submission;
    expect(preparePendingReceipt(scope, candidate, submission)).not.toBeNull(); stock.push(submission);
    await reload(); const allow = refuse("removeItem", "private-record");
    await act(async () => value.confirm(event)); await settle();
    expect(pointer()).not.toBeNull(); expect(value.recoveryBlocked).toBe(true); expect(value.notice).toContain("Reload this page");
    allow(); await reload(); expect(pointer()).toBeNull(); expect(value.recoveryBlocked).toBe(false); expect(keptRow().status).toBe("recorded");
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
    // Pressing again can never help in this window, so it says to reload instead of offering to finish discarding again.
    expect(other.value.notice).toBe(CHANGED); expect(other.value.cost.draft).toBeNull();
    await closeAll(); await mount(); await expectFreshReview();
  });
  const discardNow = async () => { let ok = false; await act(async () => { ok = await value.cost.abandon(); }); return ok; };
  /** The first window discards the cost and sends the receipt again with a new one, without an answer. */
  const sendAnotherCost = async (sent: typeof stockRequest = "lost") => {
    await act(async () => value.delivery.confirm()); await act(async () => value.cost.enable()); await act(async () => value.cost.setAmount("25.00")); await act(async () => value.cost.setConfirmed(true));
    await sendSix(sent); return { kept: pointer(), row: stored(":delivery:") };
  };
  /** Another window's save or preparation of its cost, whose answer arrives only when the returned function runs. The server has kept it. */
  function holdNextWrite(action: "save" | "prepare") {
    let arrive = () => {}, held = false; const wait = new Promise<void>(resolve => { arrive = resolve; });
    vi.mocked(fetch).mockImplementation(async (raw, init) => {
      const answer = await server(raw, init);
      if (!held && String(raw).includes("/cost-draft") && init?.body && JSON.parse(String(init.body)).action === action) { held = true; await wait; }
      return answer;
    });
    return async () => { await act(async () => arrive()); await settle(); };
  }
  it("keeps the cost added after the discard when another window's save of the old cost is answered late", async () => {
    await enterSix(); const other = await openSecond(), arrive = holdNextWrite("save");
    await act(async () => { void other.value.cost.setAmount("21.00"); }); await settle();
    await tryAgain(); await sendSix("lost"); expect(await discardNow()).toBe(true);
    const now = await sendAnotherCost("answer lost"); vi.mocked(fetch).mockImplementation(server);
    await arrive(); expect(pointer()).toBe(now.kept); expect(other.value.notice).toBe(CHANGED);
    await closeAll(); await mount(); expect(keptRow().status).toBe("prepared"); expect(value.pending?.submission).toMatchObject({ costRecord: { id: record!.id } });
  });
  it("keeps the cost added after the discard when another window's preparation of the old cost is answered late", async () => {
    await enterSix(); const other = await openSecond(), arrive = holdNextWrite("prepare");
    await act(async () => { void other.value.confirm(event); }); await settle(); expect(record?.state).toBe("prepared");
    await reload(); expect(await discardNow()).toBe(true);
    const now = await sendAnotherCost("answer lost"); vi.mocked(fetch).mockImplementation(server);
    await arrive(); expect(pointer()).toBe(now.kept); expect(other.value.notice).toBe(CHANGED);
    await closeAll(); await mount(); expect(keptRow().status).toBe("prepared"); expect(value.pending?.submission).toMatchObject({ costRecord: { id: record!.id } });
  });
  it("doesn’t put an older state of the same cost back when the other window’s first check is answered late", async () => {
    await enterSix(); const late = delayCostChecks(), other = await openSecond(); await sendSix("lost"); const kept = pointer();
    await late.arrive(); expect(pointer()).toBe(kept); expect(other.value.notice).toBe(CHANGED); expect(other.value.recoveryBlocked).toBe(true);
  });
  it("says to reload, and doesn’t offer Finish discarding again, when the kept list changed since this window read it", async () => {
    await prepareSix("lost"); const name = Object.keys(localStorage).find(item => item.includes(":delivery:"))!;
    localStorage.setItem(name, JSON.stringify({ ...JSON.parse(localStorage.getItem(name)!), sourceText: "Changed in another window" }));
    await act(async () => { expect(await value.cost.abandon()).toBe(false); }); await settle();
    expect(value.notice).toBe(CHANGED); expect(value.cost.draft).toBeNull(); expect(keptRow().status).toBe("prepared"); expect(pointer()).not.toBeNull();
    await act(async () => { expect(await value.cost.retryRetention()).toBe(false); }); expect(value.cost.draft).toBeNull();
  });
  it("opens the row when the copy without a cost belongs to another receipt", async () => {
    await loseDiscardAnswer(); expect(preparePendingReceipt(scope, candidate, { ...keptRow().submission, operationKey: id(77) })).not.toBeNull();
    expect(await tryAgain()).toBe(true); expect(keptRow()).toMatchObject({ status: "review", submission: null, confirmedRevision: null }); expect(pointer()).toBeNull();
  });
  it("discards nothing from a window whose cost was already replaced in another one", async () => {
    await prepareSix("lost"); const other = await openSecond(); await act(async () => { expect(await value.cost.abandon()).toBe(true); });
    const now = await sendAnotherCost(); await act(async () => { expect(await other.value.cost.abandon()).toBe(false); });
    expect(other.value.notice).toBe(CHANGED); expect(other.value.recoveryBlocked).toBe(true); expect(pointer()).toBe(now.kept); expect(stored(":delivery:")).toBe(now.row); expect(record?.state).toBe("prepared");
  });
  it("ignores a late answer to a discard once another window went on with a new cost", async () => {
    await prepareSix("lost"); const other = await openSecond(); let arrive = () => {}; const wait = new Promise<void>(resolve => { arrive = resolve; });
    vi.mocked(fetch).mockImplementationOnce(server).mockImplementationOnce(async (raw, init) => { const answer = await server(raw, init); await wait; return answer; });
    let done: Promise<boolean>; await act(async () => { done = other.value.cost.abandon(); }); await settle(); expect(record?.state).toBe("abandoned");
    expect(await tryAgain()).toBe(true); const now = await sendAnotherCost();
    await act(async () => { arrive(); expect(await done).toBe(false); }); expect(other.value.notice).toBe(CHANGED); expect(other.value.cost.draft).toBeNull();
    expect(pointer()).toBe(now.kept); expect(stored(":delivery:")).toBe(now.row);
  });
  it("doesn’t keep its own unsaved cost over the one another window added", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event)); const other = await openSecond();
    vi.mocked(fetch).mockImplementation(async (raw, init) => String(raw).includes("/cost-draft") && init?.body ? response({}, 503) : server(raw, init));
    await act(async () => other.value.cost.enable()); expect(other.value.cost.blocked).toBe(true); expect(records.size).toBe(0);
    vi.mocked(fetch).mockImplementation(server); await act(async () => value.cost.enable()); const kept = pointer(); expect(kept).not.toBeNull();
    await act(async () => { expect(await other.value.cost.retryRetention()).toBe(false); });
    expect(pointer()).toBe(kept); expect(records.size).toBe(1); expect(other.value.notice).toBe(CHANGED);
  });
  const foreign = () => JSON.stringify({ version: 1, scope: partition, id: id(90), revision: 1, state: "draft" });
  const pointerKey = () => scopeStorageKey(partition, "private-record");
  it("doesn’t put a first cost back when another window recovered and discarded it before the answer came", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
    const arrive = holdNextWrite("save"); await act(async () => { void value.cost.enable(); }); await settle();
    expect(record?.state).toBe("draft"); expect(pointer()).toBeNull();
    const other = await openSecond(); expect(other.value.cost.record?.id).toBe(record!.id);
    await act(async () => { expect(await other.value.cost.abandon()).toBe(true); }); expect(record?.state).toBe("abandoned"); expect(pointer()).toBeNull();
    await arrive(); expect(pointer()).toBeNull(); expect(value.notice).toBe(CHANGED);
  });
  it("doesn’t replace the reference to another window’s cost with a first save", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
    localStorage.setItem(pointerKey(), foreign());
    await act(async () => value.cost.enable()); expect(pointer()).toBe(foreign()); expect(value.notice).toBe(CHANGED);
  });
  it("doesn’t replace the reference to another window’s cost when this window prepares its own", async () => {
    await enterSix(); localStorage.setItem(pointerKey(), foreign());
    await act(async () => value.confirm(event)); expect(pointer()).toBe(foreign()); expect(stock).toEqual([]);
  });
});

describe("trying to keep a cost again while another window moved on", () => {
  const failWrites = () => vi.mocked(fetch).mockImplementation(async (raw, init) => String(raw).includes("/cost-draft") && init?.body ? response({}, 503) : server(raw, init));
  /** This window's change to the amount isn't kept, and another window has a say before it tries again. */
  async function unkeptChange() {
    await enterSix(); const other = await openSecond();
    failWrites(); await act(async () => value.cost.setAmount("22.00")); await settle(); expect(value.cost.blocked).toBe(true);
    vi.mocked(fetch).mockImplementation(server); return other;
  }
  it("doesn’t write this window’s older amount over a newer one another window kept", async () => {
    const other = await unkeptChange(); await act(async () => other.value.cost.setAmount("21.00")); await settle(); expect(record?.draft.costAmount).toBe("21.00");
    expect(await tryAgain()).toBe(false); expect(record?.draft.costAmount).toBe("21.00"); expect(value.notice).toBe(CHANGED); expect(value.cost.draft).toBeNull();
  });
  it("finishes a discard another window made, rather than asking to keep the cost again", async () => {
    const other = await unkeptChange(); await act(async () => { expect(await other.value.cost.abandon()).toBe(true); });
    expect(await tryAgain()).toBe(false); expect(record?.state).toBe("abandoned"); expect(value.notice).toBe(CHANGED); expect(value.cost.draft).toBeNull();
  });
  it("still keeps this window’s own change whose answer was lost", async () => {
    await enterSix(); vi.mocked(fetch).mockImplementation(async (raw, init) => { const answer = await server(raw, init); if (String(raw).includes("/cost-draft") && init?.body) throw new Error("lost answer"); return answer; });
    await act(async () => value.cost.setAmount("22.00")); await settle(); expect(value.cost.blocked).toBe(true); expect(record?.draft.costAmount).toBe("22.00");
    vi.mocked(fetch).mockImplementation(server); expect(await tryAgain()).toBe(true); expect(value.cost.blocked).toBe(false); expect(record?.draft.costAmount).toBe("22.00"); expect(JSON.parse(pointer()!).revision).toBe(record!.revision);
  });
  it("keeps saying to reload when a second queued save meets the block the first one left", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event)); await act(async () => value.cost.enable());
    localStorage.setItem(scopeStorageKey(partition, "private-record"), JSON.stringify({ version: 1, scope: partition, id: id(90), revision: 1, state: "draft" }));
    await act(async () => { value.cost.setAmount("1.00"); value.cost.setAmount("2.00"); }); await settle();
    expect(value.notice).toBe(CHANGED); expect(value.cost.draft).toBeNull();
    await act(async () => requestPilotVisibilityCheck()); await settle(); expect(value.notice).toBe(CHANGED);
    await act(async () => { expect(value.cost.canLeave()).toBe(false); }); expect(value.notice).toBe(CHANGED);
  });
});

describe("a second window that opens the receipt while a save's answer is out", () => {
  it("keeps what was typed after that save, because both windows hold the same record", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
    await act(async () => value.cost.enable()); await act(async () => value.cost.setAmount("20")); await settle();
    let arrive = () => {}, held = false; const wait = new Promise<void>(resolve => { arrive = resolve; });
    vi.mocked(fetch).mockImplementation(async (raw, init) => { const answer = await server(raw, init); if (!held && String(raw).includes("/cost-draft") && init?.body) { held = true; await wait; } return answer; });
    await act(async () => value.cost.setAmount("2")); await settle(); expect(held).toBe(true);
    await act(async () => value.cost.setAmount("22"));
    // The other window read the record the server has just saved and stored its reference.
    localStorage.setItem(scopeStorageKey(partition, "private-record"), JSON.stringify({ version: 1, scope: partition, id: record!.id, revision: record!.revision, state: record!.state }));
    await act(async () => arrive()); await settle();
    expect(value.notice).not.toBe(CHANGED); expect(value.cost.blocked).toBe(false);
    expect(JSON.stringify(record!.draft)).toContain("22"); expect(JSON.parse(pointer()!).revision).toBe(record!.revision);
  });
});

describe("a second window that already shows a save this one has no answer for", () => {
  const recovered = () => localStorage.setItem(scopeStorageKey(partition, "private-record"), JSON.stringify({ version: 1, scope: partition, id: record!.id, revision: record!.revision, state: record!.state }));
  it("leaves that window's reference alone when the first save is answered and the server then can't be asked", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
    let arrive = () => {}, held = false; const wait = new Promise<void>(resolve => { arrive = resolve; });
    vi.mocked(fetch).mockImplementation(async (raw, init) => {
      if (held && String(raw).includes("/cost-draft?") && !init?.body) return response({}, 503);
      const answer = await server(raw, init); if (!held && String(raw).includes("/cost-draft") && init?.body) { held = true; await wait; } return answer; });
    await act(async () => { void value.cost.enable(); await new Promise(resolve => setTimeout(resolve, 0)); }); await settle(); expect(held).toBe(true);
    await act(async () => value.setPackageCount("7")); await act(async () => value.setPackageCount("8"));
    recovered(); await act(async () => arrive()); await settle();
    expect(value.notice).not.toBe(CHANGED); expect(value.cost.blocked).toBe(false); expect(record?.draft.packageCount).toBe("8"); expect(JSON.parse(pointer()!).revision).toBe(record!.revision);
  });
  it("keeps what was typed after a save whose answer never came", async () => {
    await enterSix(); let lost = false;
    vi.mocked(fetch).mockImplementation(async (raw, init) => { const answer = await server(raw, init); if (!lost && String(raw).includes("/cost-draft") && init?.body) { lost = true; throw new Error("lost answer"); } return answer; });
    await act(async () => { value.cost.setAmount("2"); value.cost.setAmount("22"); }); await settle();
    expect(record?.draft.costAmount).toBe("2"); expect(value.cost.blocked).toBe(true); recovered();
    expect(await tryAgain()).toBe(true); expect(value.notice).not.toBe(CHANGED); expect(record?.draft.costAmount).toBe("22"); expect(JSON.parse(pointer()!).revision).toBe(record!.revision);
  });
});

describe("a first save whose check of the server can't be answered", () => {
  it("leaves the reference it recovered, which the first window may count on by now", async () => {
    await enterSix(); localStorage.removeItem(scopeStorageKey(partition, "private-record")); let checks = 0;
    vi.mocked(fetch).mockImplementation(async (raw, init) => String(raw).includes("/cost-draft") && !init?.body && ++checks > 1 ? response({}, 503) : server(raw, init));
    await openSecond(); expect(checks).toBeGreaterThan(1); expect(JSON.parse(pointer()!)).toMatchObject({ id: record!.id, revision: record!.revision });
    await act(async () => { value.cost.setAmount("2"); value.cost.setAmount("22"); }); await settle();
    expect(value.notice).not.toBe(CHANGED); expect(value.cost.blocked).toBe(false); expect(record?.draft.costAmount).toBe("22");
  });
  it("lets the person try again and keeps the change made meanwhile, without calling it another window", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
    let refused = false, answer = () => {}; const held = new Promise<void>(resolve => { answer = resolve; });
    vi.mocked(fetch).mockImplementation(async (raw, init) => { if (!refused && String(raw).includes("/cost-draft?") && !init?.body && record) { refused = true; await held; return response({}, 503); } return server(raw, init); });
    await act(async () => { void value.cost.enable(); await new Promise(resolve => setTimeout(resolve, 0)); });
    await act(async () => { value.setPackageCount("7"); answer(); }); await settle();
    expect(refused).toBe(true); expect(value.cost.blocked).toBe(true); expect(value.notice).not.toBe(CHANGED);
    vi.mocked(fetch).mockImplementation(server);
    expect(await tryAgain()).toBe(true); expect(value.cost.blocked).toBe(false); expect(record?.draft.packageCount).toBe("7"); expect(JSON.parse(pointer()!).revision).toBe(record!.revision);
  });
});

describe("a change to the receipt while the first cost save is out", () => {
  it("reaches the kept cost, so the receipt isn't frozen at a count its cost doesn't have", async () => {
    await mount(); await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
    let arrive = () => {}, held = false; const wait = new Promise<void>(resolve => { arrive = resolve; });
    vi.mocked(fetch).mockImplementation(async (raw, init) => { const answer = await server(raw, init); if (!held && String(raw).includes("/cost-draft") && init?.body) { held = true; await wait; } return answer; });
    await act(async () => { void value.cost.enable(); }); await settle(); expect(held).toBe(true);
    await act(async () => value.setPackageCount("6")); await act(async () => value.setSourceRef("Invoice"));
    await act(async () => arrive()); await settle();
    expect(record?.draft).toMatchObject({ packageCount: "6", sourceRef: "Invoice" }); expect(value.cost.draft).toMatchObject({ packageCount: "6" });
    vi.mocked(fetch).mockImplementation(server);
    await act(async () => value.delivery.edit({ planned: "6", arrived: "6", excluded: "0" })); await act(async () => value.delivery.confirm());
    await act(async () => value.cost.setAmount("20.00")); await act(async () => value.cost.setConfirmed(true));
    await act(async () => value.confirm(event)); expect(record?.state).toBe("recorded"); expect(stock[0]).toMatchObject({ packageCount: 6 });
  });
});

describe("a discard on a device that never saw the row", () => {
  it("opens the row restored from the server for review, so the list is free again", async () => {
    await prepareSix("lost"); await unmount(); localStorage.clear(); sessionStorage.clear(); await mount();
    expect(keptRow().status).toBe("legacy_pending"); expect(value.cost.record?.state).toBe("prepared");
    await act(async () => { expect(await value.cost.abandon()).toBe(true); }); await settle();
    expect(record?.state).toBe("abandoned"); expect(pointer()).toBeNull();
    expect(keptRow()).toMatchObject({ status: "review", submission: null, confirmedRevision: null, accepted: "6" });
    expect(value.delivery.blocked).toBe(false); await act(async () => { expect(value.delivery.clear()).toBe(true); }); expect(value.delivery.draft?.rows).toEqual([]);
  });
  it("opens the row restored as the 101st of a full list, so Finish discarding ends and the list can be cleared", async () => {
    await prepareSix("lost"); await unmount(); localStorage.clear(); sessionStorage.clear();
    const text = `product,package_count,source_ref\n${Array.from({ length: 100 }, (_, index) => `Wine ${index},1,INV-${index}`).join("\n")}`;
    saveDeliveryDraft(importDeliveryList(partition, text, () => crypto.randomUUID())); await mount();
    expect(value.delivery.draft?.rows).toHaveLength(101); expect(value.cost.record?.state).toBe("prepared");
    await act(async () => { expect(await value.cost.abandon()).toBe(true); }); await settle();
    expect(record?.state).toBe("abandoned"); expect(pointer()).toBeNull(); expect(value.cost.blocked).toBe(false); expect(value.delivery.blocked).toBe(false);
    expect(value.delivery.draft?.rows).toHaveLength(100); expect(value.delivery.draft?.activeRowId).toBeNull();
    await act(async () => { expect(value.delivery.clear()).toBe(true); }); expect(value.delivery.draft?.rows).toEqual([]);
    await reload(); expect(value.delivery.blocked).toBe(false); expect(value.delivery.draft?.rows).toEqual([]);
  });
});
