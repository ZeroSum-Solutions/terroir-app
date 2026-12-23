import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { batchAnswer, moveRequest, setupRequest, stock, waitingLot } from "@/domains/custody/batch-move.test-helper";
import { keepPendingBatch, readPendingBatch } from "@/domains/custody/batch-move.recovery";
import { installTestLocks } from "@/domains/custody/stock-turn.test-helper";
import { countPlanKey, readCountPlan } from "@/domains/custody/count-plan-recovery";
import { canonicalPhysicalRequest } from "@/domains/custody/physical-request";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { createRequest, id, scope, user, workspace } from "@/domains/custody/venue-place.fixtures.test-helper";
import { emptyVenuePlaceDraft, venuePlaceRecoveryKey } from "@/domains/custody/venue-place-recovery";
import { CountSlicePlanner } from "../../count/count-slice-planner";
import { ServiceMore } from "../service-more-sections";
import { StockWorkspaceLoader } from "../stock-workspace";
import { createWorkspaceAccess, WorkspaceAccessContext } from "../workspace-access";

vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
  const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); };
return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });

type Reply = (body: string) => Response | Promise<Response>;
let root: Root, container: HTMLDivElement, locks: ReturnType<typeof installTestLocks>, places = workspace, reply: Reply, fresh = stock(), posts: string[], placementOpen = false;
beforeEach(() => {
  localStorage.clear(); locks = installTestLocks(); committed.mockClear(); batchWork.mockClear(); placementOpen = false; places = workspace; reply = (body) => batchAnswer(body); fresh = stock(); posts = [];
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/pilot/places/batch")) { posts.push(String(init?.body)); return reply(String(init?.body)); }
    return Response.json(url.startsWith("/api/pilot/places") ? places : fresh);
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); expect(locks.held()).toEqual([]); locks.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** One more than a single request takes. */
const many = Array.from({ length: 51 }, (_, index) => waitingLot(id(1000 + index), 4));
const settle = () => act(async () => { for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const button = (start: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.startsWith(start));
async function click(start: string) { const node = button(start); if (!node) throw new Error(`no button ${start}`); await act(async () => node.click()); await settle(); }
const field = (start: string) => [...container.querySelectorAll("label")].find((node) => node.textContent?.startsWith(start))!.querySelector<HTMLInputElement | HTMLSelectElement>("input, select")!;
async function fill(start: string, value: string) { await act(async () => { const node = field(start);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value")!.set!.call(node, value); node.dispatchEvent(new Event(node.tagName === "SELECT" ? "change" : "input", { bubbles: true })); }); }
const committed = vi.fn(), batchWork = vi.fn();
function More({ initial, locked = false }: { initial: ReturnType<typeof stock>; locked?: boolean }) {
  const [data, setData] = useState(initial);
  return <ServiceMore data={data} canAct viewOnly={false} setupLots={data.lots.filter((lot) => lot.materializedCount === 0)} setupDisabled={locked} setupHint="" onPrepare={vi.fn()} onBatchWork={batchWork}
    places={{ selected: null, choices: null, onChoose: vi.fn(), refText: (value: string) => value, getServiceWork: () => ({ state: "clear" }) as never, locked, lockedHint: locked ? "Finish the pour first." : "",
      onCommitted: () => { committed(); setData(fresh); }, onDirty: vi.fn(), needsAttention: false, placementOpen } as never} />;
}
const access = createWorkspaceAccess({});
function Lease({ allowed, children }: { allowed: boolean; children: ReactNode }) {
  return <WorkspaceAccessContext.Provider value={{ access, generation: access.generation, allowed }}>{children}</WorkspaceAccessContext.Provider>;
}
async function open(title: string) { const summary = [...container.querySelectorAll("summary, button")].find((node) => node.textContent?.includes(title)) as HTMLElement; await act(async () => summary.click()); await settle(); }
async function openMove(locked = false, initial = stock()) {
  await act(async () => root.render(<More initial={initial} locked={locked} />)); await settle();
  await open("Stock by wine"); await click("Show places"); await click("Move bottles");
}

describe("moving many bottles from Stock by wine", () => {
  it("moves the chosen number with one confirm and shows how many moved", async () => {
    await openMove();
    expect(button("Move bottles")!.disabled).toBe(true);
    await fill("How many", "4"); expect(container.textContent).toContain("Enter how many to move, from 1 to 3.");
    await fill("How many", "2"); await fill("To", id(13));
    expect(posts).toEqual([]);
    await click("Move 2 bottles to Cellar › Bin");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0])).toEqual({ ...moveRequest, operationKey: expect.any(String) });
    // Nothing was in that bin before, so the stock on screen has no name for it.
    expect(container.textContent).toMatch(/2 bottles moved to Cellar › Bin \(ref \w+\)\./);
    expect(committed).toHaveBeenCalledTimes(1); expect(localStorage.length).toBe(0);
  });
  it("shows a review message when the count is stale, and moves nothing", async () => {
    reply = () => Response.json({ code: "batch_review_required" }, { status: 409 });
    await openMove(); await fill("How many", "2"); await fill("To", id(13)); await click("Move 2 bottles");
    expect(container.textContent).toContain("so nothing was moved. Check the new numbers");
    expect(readPendingBatch("move", user, scope)).toBeNull(); expect(field("How many").value).toBe("2");
  });
  it("keeps an unanswered move, blocks another, and checks it again with the same request", async () => {
    reply = () => { throw new Error("offline"); };
    await openMove(); await fill("How many", "2"); await fill("To", id(13)); await click("Move 2 bottles");
    expect(container.textContent).toContain("Checking again never moves them twice."); expect(button("Move 2 bottles")!.disabled).toBe(true);
    // A refusal of the repeat says nothing about the first send.
    reply = () => new Response(null, { status: 403 }); await click("Check again");
    expect(readPendingBatch("move", user, scope)).not.toBeNull();
    reply = (body) => batchAnswer(body, { replayed: true }); await click("Check again");
    expect(new Set(posts).size).toBe(1); expect(posts).toHaveLength(3);
    expect(container.textContent).toContain("2 bottles moved to"); expect(container.textContent).toContain("it wasn’t recorded twice"); expect(localStorage.length).toBe(0);
  });
  it("closes the form when checking again confirms its move, so it can’t be pressed twice", async () => {
    reply = () => { throw new Error("offline"); };
    await openMove(); await fill("How many", "2"); await fill("To", id(13)); await click("Move 2 bottles");
    reply = (body) => batchAnswer(body, { replayed: true }); await click("Check again");
    expect(button("Move 2 bottles")).toBeUndefined(); expect(container.textContent).not.toContain("How many");
    await click("Move bottles"); expect(field("How many").value).toBe(""); expect(posts).toHaveLength(2);
  });
  it("says that set-up deliveries go first, and when older bottles here are not set up", async () => {
    const data = stock(); data.lots[0].receivedAt = "2026-12-08T10:00:00Z"; data.lots[1].receivedAt = "2026-12-07T10:00:00Z";
    await openMove(false, data);
    expect(container.textContent).toContain("The oldest set-up delivery goes first."); expect(container.textContent).toContain("Some older bottles here aren’t set up yet, so newer ones may go before them.");
  });
  it("can check an unanswered move while stock is out of date, but sends nothing new", async () => {
    keepPendingBatch(moveRequest);
    await act(async () => root.render(<Lease allowed={false}><More initial={stock()} locked /></Lease>)); await settle();
    await click("Check again");
    expect(posts).toHaveLength(1); expect(container.textContent).toContain("2 bottles moved to"); expect(localStorage.length).toBe(0);
  });
  it("opens Stock by wine for a move left unanswered by an earlier visit, without sending it", async () => {
    keepPendingBatch(moveRequest);
    await act(async () => root.render(<More initial={stock()} />)); await settle();
    expect(button("Check again")).toBeDefined(); expect(posts).toEqual([]);
  });
  it("offers to set up bottles that can’t move yet, and says why it is locked", async () => {
    await openMove(true);
    expect(container.textContent).toContain("4 bottles here aren’t set up yet"); expect(container.textContent).toContain("Finish the pour first.");
    expect(button("Set up 4 bottles")!.disabled).toBe(true);
  });
  it("hides moving from people who can’t put sealed bottles away", async () => {
    places = { ...workspace, permissions: { managePlaces: true, placeSealed: false } };
    await act(async () => root.render(<More initial={stock()} />)); await settle(); await open("Stock by wine"); await click("Show places");
    expect(button("Move bottles")).toBeUndefined();
  });
  it("sets up every waiting delivery in one request", async () => {
    await act(async () => root.render(<More initial={stock([waitingLot(id(26), 4), waitingLot(id(25), 4)])} />)); await settle();
    await open("Set up received bottles"); await click("Set up all 2 deliveries");
    expect(posts.map((body) => JSON.parse(body).command)).toEqual([{ version: 1, lotIds: [id(25), id(26)] }]);
    expect(container.textContent).toContain("8 bottles set up from 2 deliveries.");
  });
  it("shows an unanswered set-up as waiting for an answer, not as bottles to set up", async () => {
    keepPendingBatch(setupRequest);
    await act(async () => root.render(<More initial={stock([waitingLot(id(25), 4), waitingLot(id(26), 4), waitingLot(id(27), 4)])} />)); await settle();
    expect(container.textContent).toContain("Set up received bottles (1)");
    expect(container.textContent).toContain("We couldn’t confirm that 2 deliveries were set up, so they’re waiting for an answer.");
    expect([...container.querySelectorAll("button")].filter((node) => node.textContent === "Set up 4 bottles")).toHaveLength(1);
    const cell = [...container.querySelectorAll("dt")].find((node) => node.textContent === "Not set up yet")!.nextElementSibling!;
    expect(cell.textContent).toBe("4 · 8 waiting for an answer");
  });
  it("stops between two set-up requests when access is being checked again", async () => {
    access.grant(true);
    reply = (body) => { access.invalidate(); return batchAnswer(body); };
    await act(async () => root.render(<Lease allowed><More initial={stock(many)} /></Lease>)); await settle();
    await open("Set up received bottles"); await click("Set up all 51 deliveries");
    expect(posts).toHaveLength(1); expect(readPendingBatch("setup", user, scope)).toBeNull();
    expect(container.textContent).toContain("50 of 51 deliveries are confirmed as set up. 1 wasn’t sent."); expect(container.textContent).toContain("Nothing more was sent, because your access was being checked again"); expect(container.textContent).not.toContain("Nothing was sent");
  });
  it.each([["refused", () => Response.json({ code: "batch_review_required" }, { status: 409 })], ["confirmed", null]] as const)("keeps the saved request and “Check again” in step when a %s answer arrives after the session changed", async (_name, refusal) => {
    let answer!: () => void; reply = (body) => new Promise<Response>((resolve) => { answer = () => resolve(refusal ? refusal() : batchAnswer(body)); });
    await openMove(); await fill("How many", "2"); await fill("To", id(13)); await click("Move 2 bottles");
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); }); await settle();
    expect(button("Check again")).toBeDefined();
    await act(async () => answer()); await settle();
    expect(readPendingBatch("move", user, scope)).not.toBeNull(); expect(button("Check again")).toBeDefined();
    // The server repeats a recorded answer; a refused request was never recorded, so it is refused again.
    reply = (body) => refusal ? refusal() : batchAnswer(body, { replayed: true }); await click("Check again");
    expect(new Set(posts).size).toBe(1); expect(readPendingBatch("move", user, scope)).toBeNull(); expect(container.textContent).toContain(refusal ? "This check moved nothing" : "2 bottles moved to");
    if (refusal) expect(container.textContent).not.toContain("2 bottles moved to"); else expect(container.textContent).toContain("it wasn’t recorded twice");
  });
  it("says so when the place the bottles are in is inside one that is no longer used", async () => {
    places = { ...workspace, places: workspace.places.map((place) => place.placeId === id(11) ? { ...place, active: false } : place) };
    await openMove(); await fill("How many", "2");
    expect(container.textContent).toContain("The place these bottles are in is no longer used"); expect(button("Move bottles")!.disabled).toBe(true);
  });
  it("accepts a pasted reason that ends in a hidden character, as it is sent", async () => {
    await openMove(); await fill("How many", "2"); await fill("To", id(13)); await fill("Reason", "For the bar\u0007"); await click("Move 2 bottles");
    expect(JSON.parse(posts[0]).command.reason).toBe("For the bar");
  });
  it("sends no batch while a place change is open, and tells the screen when one waits for an answer", async () => {
    placementOpen = true; await openMove(); await fill("How many", "2"); await fill("To", id(13));
    expect(button("Move 2 bottles")!.disabled).toBe(true); expect(container.textContent).toContain("A place change is still open under “Places”.");
    await act(async () => root.unmount()); root = createRoot(container); placementOpen = false; keepPendingBatch(moveRequest);
    await act(async () => root.render(<More initial={stock()} />)); await settle();
    expect(batchWork).toHaveBeenLastCalledWith({ sending: false, move: moveRequest, setup: null }); await click("Check again"); expect(batchWork).toHaveBeenLastCalledWith({ sending: false, move: null, setup: null });
  });
  it.each([["service", "a bottle entry on this device"], ["placement", "a place change on this device"], ["setup", "another set-up or move of several bottles of this wine"], ["count", "a count on this device"]] as const)("sends no move while another tab’s %s request has no answer, and says where to check it", async (kind, words) => {
    await openMove(); await fill("How many", "2"); await fill("To", id(13));
    if (kind === "setup") keepPendingBatch(setupRequest);
    else if (kind === "placement") localStorage.setItem(venuePlaceRecoveryKey(user, scope), JSON.stringify({ version: 1, actorUserId: user, scope, draft: emptyVenuePlaceDraft(), journal: { request: createRequest, requestSha256: "0".repeat(64), status: "uncertain" } }));
    else { const base = { version: 1, actorUserId: user, scope, operationKey: id(810) } as const;
      const request = kind === "count" ? { ...base, action: "begin_count", command: { version: 1, bottleIds: [], lotIds: [id(811)] } } as const : { ...base, action: "materialize", command: { version: 1, lotId: id(811) } } as const;
      localStorage.setItem(physicalRecoveryKey(user, scope, kind), JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "uncertain" })); }
    await click("Move 2 bottles");
    expect(posts).toEqual([]); expect(readPendingBatch("move", user, scope)).toBeNull(); expect(container.textContent).toContain(`Nothing new was sent, because ${words}`);
  });
  it("keeps an unrelated delivery on offer while a set-up of others has no answer", async () => {
    keepPendingBatch(setupRequest);
    await act(async () => root.render(<More initial={stock([waitingLot(id(25), 4), waitingLot(id(26), 4), waitingLot(id(27), 4)])} />)); await settle();
    const list = container.querySelector('ul[aria-label="Received bottles to set up"]')!;
    expect(list.querySelectorAll("button")).toHaveLength(1); expect(list.querySelector("button")!.disabled).toBe(false);
  });
  it("opens a set-up left unanswered by an earlier visit and checks it with the same request", async () => {
    keepPendingBatch(setupRequest); reply = (body) => batchAnswer(body, { replayed: true, before: [id(25)] });
    await act(async () => root.render(<More initial={stock([waitingLot(id(25), 4), waitingLot(id(26), 4)])} />)); await settle();
    const shown = [...container.querySelectorAll("details")].filter((node) => node.open).map((node) => node.textContent);
    expect(shown).toHaveLength(1); expect(shown[0]).toContain("Set up received bottles (0)"); expect(shown[0]).toContain("Check again"); expect(posts).toEqual([]);
    await click("Check again");
    expect(posts.map((body) => JSON.parse(body))).toEqual([setupRequest]); expect(localStorage.length).toBe(0);
    expect(container.textContent).toContain("4 bottles set up from 1 delivery. 1 delivery was already set up.");
  });
  it("says how far it got in Service when the second of two set-up requests is refused", async () => {
    let sent = 0; reply = (body) => ++sent === 2 ? Response.json({ code: "batch_rejected" }, { status: 409 }) : batchAnswer(body);
    await act(async () => root.render(<More initial={stock(many)} />)); await settle();
    await open("Set up received bottles"); await click("Set up all 51 deliveries");
    expect(posts).toHaveLength(2); expect(container.textContent).toContain("50 of 51 deliveries are confirmed as set up. 1 wasn’t accepted."); expect(container.textContent).toContain("The last request set nothing up");
  });
});

describe("an unanswered request when stock can’t be read in full", () => {
  it("can still be checked beside the page by page browser", async () => {
    keepPendingBatch(moveRequest);
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => url.startsWith("/api/pilot/places/batch") ? inner(url, init)
      : Response.json({ code: "stock_too_large", message: "Too many records.", actorUserId: user, scope }, { status: 413 })));
    await act(async () => root.render(<StockWorkspaceLoader initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} preserveOnRefresh>{() => null}</StockWorkspaceLoader>)); await settle();
    expect(container.textContent).toContain("Too many records."); expect(posts).toEqual([]);
    await click("Check again");
    expect(posts).toHaveLength(1); expect(container.textContent).toContain("2 bottles moved to"); expect(localStorage.length).toBe(0);
  });
});

describe("setting up deliveries before a count", () => {
  const waiting = stock([waitingLot(id(25), 4), waitingLot(id(26), 4)]);
  const lot = (lotId: string) => ({ ...waitingLot(lotId, 4), materializedCount: 4 });
  const planner = (data = waiting) => act(async () => root.render(<CountSlicePlanner data={data} disabled={false} begin={vi.fn()} />));
  const planned = () => readCountPlan(localStorage, user, scope).plan!.slices.flatMap((slice) => JSON.stringify(slice.selector)).join();
  it("sets them up, then plans the count with them", async () => {
    fresh = stock([lot(id(25)), lot(id(26))]);
    await planner(); await click("Set up 2 deliveries and plan the count");
    expect(posts).toHaveLength(1); expect(container.textContent).toContain("8 bottles set up from 2 deliveries."); expect(container.textContent).toContain("The count below includes them.");
    expect(planned()).toContain(id(25)); expect(planned()).toContain(id(26)); expect(button("Set up 2")).toBeUndefined(); expect(container.textContent).not.toContain("Not set up yet");
  });
  it("says what is done and what isn’t when only the first of two requests is confirmed", async () => {
    let sent = 0; reply = (body) => { if (++sent === 2) throw new Error("offline"); return batchAnswer(body); };
    fresh = stock(many.map((item, index) => index < 50 ? lot(item.lotId) : item));
    await planner(stock(many)); await click("Set up 51 deliveries");
    expect(posts).toHaveLength(2); expect(posts.map((body) => JSON.parse(body).command.lotIds.length)).toEqual([50, 1]);
    expect(container.textContent).toContain("200 bottles set up from 50 deliveries."); expect(container.textContent).toContain("50 of 51 deliveries are confirmed as set up. 1 is waiting for an answer.");
    expect(container.textContent).not.toContain("The count below includes them."); expect(container.textContent).toContain("The count below may not include everything: 1 delivery isn’t confirmed as set up.");
    expect(container.textContent).not.toContain("so they can’t be counted");
    expect(planned()).toContain(many[49].lotId); expect(planned()).not.toContain(many[50].lotId);
    reply = (body) => batchAnswer(body, { replayed: true }); fresh = stock(many.map((item) => lot(item.lotId))); await click("Check again");
    expect(new Set(posts).size).toBe(2); expect(container.textContent).toContain("The count below includes them."); expect(planned()).toContain(many[50].lotId);
  });
  it("keeps the rest on offer when the second request is refused", async () => {
    let sent = 0; reply = (body) => ++sent === 2 ? Response.json({ code: "batch_rejected" }, { status: 409 }) : batchAnswer(body);
    fresh = stock(many.map((item, index) => index < 50 ? lot(item.lotId) : item));
    await planner(stock(many)); await click("Set up 51 deliveries");
    expect(container.textContent).toContain("50 of 51 deliveries are confirmed as set up. 1 wasn’t accepted."); expect(container.textContent).toContain("The last request set nothing up");
    expect(container.textContent).not.toContain("The count below includes them."); expect(button("Set up 1 delivery and plan the count")).toBeDefined();
  });
  it("doesn’t call bottles both not set up and maybe set up when the reply is lost", async () => {
    reply = () => { throw new Error("offline"); };
    await planner(); await click("Set up 2 deliveries");
    expect(container.textContent).toContain("waiting for an answer"); expect(container.textContent).not.toContain("aren’t set up yet, so they can’t be counted");
  });
  it("doesn’t say the count includes a delivery that the new plan can’t count", async () => {
    fresh = stock([lot(id(25))]);
    await planner(); await click("Set up 2 deliveries");
    expect(container.textContent).toContain("8 bottles set up"); expect(container.textContent).not.toContain("The count below includes them."); expect(container.textContent).toContain("1 delivery isn’t in the count below.");
  });
  it("reads and plans once when “Plan the count” is pressed twice, and offers no set-up meanwhile", async () => {
    fresh = { ...stock(), actorUserId: id(99) };
    let sent = 0; reply = (body) => ++sent === 2 ? Response.json({ code: "batch_rejected" }, { status: 409 }) : batchAnswer(body);
    await planner(stock(many)); await click("Set up 51 deliveries");
    const reads = () => vi.mocked(fetch).mock.calls.filter(([url]) => !String(url).startsWith("/api/pilot/places")).length, before = reads();
    fresh = stock(many.map((item, index) => index < 50 ? lot(item.lotId) : item));
    const again = button("Plan the count from current stock")!, setUp = button("Set up 1 delivery and plan the count")!;
    await act(async () => { again.click(); again.click(); setUp.click(); }); await settle();
    expect(reads()).toBe(before + 1); expect(posts).toHaveLength(2);
  });
  it("replaces nothing once a part has started", async () => {
    await planner(stock([]));
    await act(async () => container.querySelector<HTMLInputElement>("input[data-count-slice-review]")!.click());
    const key = countPlanKey(user, scope), plan = JSON.parse(localStorage.getItem(key)!);
    plan.slices[0].status = "active"; plan.slices[0].sessionId = id(700); localStorage.setItem(key, JSON.stringify(plan)); const before = localStorage.getItem(key);
    await act(async () => root.unmount()); root = createRoot(container);
    await planner();
    expect(button("Set up 2")).toBeUndefined(); expect(container.textContent).toContain("Finish or set aside every part of the count below first.");
    expect(localStorage.getItem(key)).toBe(before);
  });
  it("says the bottles are set up when the count can’t be planned, and offers it again", async () => {
    fresh = { ...stock(), actorUserId: id(99) };
    await planner(); await click("Set up 2 deliveries");
    expect(container.textContent).toContain("The bottles are set up, but the count couldn’t be planned yet.");
    fresh = stock([lot(id(25)), lot(id(26))]); await click("Plan the count from current stock");
    expect(posts).toHaveLength(1); expect(container.textContent).toContain("The count below includes them.");
  });
});
