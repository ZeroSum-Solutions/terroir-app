import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { batchAnswer, moveRequest, setupRequest, stock, waitingLot } from "@/domains/custody/batch-move.test-helper";
import { batchKey, keepPendingBatch, readPendingBatch } from "@/domains/custody/batch-move.recovery";
import { takeStockTurn } from "@/domains/custody/stock-turn";
import { installTestLocks } from "@/domains/custody/stock-turn.test-helper";
import { countPlanKey, readCountPlan } from "@/domains/custody/count-plan-recovery";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { id, scope, user, workspace } from "@/domains/custody/venue-place.fixtures.test-helper";
import { CountSlicePlanner } from "../../count/count-slice-planner";
import { ServiceMore } from "../service-more-sections";
import { StockWorkspaceLoader } from "../stock-workspace";
import { VenueAccessProvider } from "../venue-access";
import { createWorkspaceAccess, WorkspaceAccessContext } from "../workspace-access";

vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
  const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); };
return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });

type Reply = (body: string) => Response | Promise<Response>;
let root: Root, second: Root, container: HTMLDivElement, other: HTMLDivElement, locks: ReturnType<typeof installTestLocks>, places = workspace, reply: Reply, fresh = stock(), posts: string[], placementOpen = false;
beforeEach(() => {
  localStorage.clear(); locks = installTestLocks(); committed.mockClear(); batchWork.mockClear(); placementOpen = false; places = workspace; reply = (body) => batchAnswer(body); fresh = stock(); posts = [];
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/pilot/places/batch")) { posts.push(String(init?.body)); return reply(String(init?.body)); }
    return Response.json(url.startsWith("/api/pilot/places") ? places : fresh);
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container); other = document.createElement("div"); document.body.append(other); second = createRoot(other);
});
afterEach(async () => { await act(async () => { root.unmount(); second.unmount(); }); container.remove(); other.remove(); expect(locks.held()).toEqual([]); locks.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** One more than a single request takes. */
const many = Array.from({ length: 51 }, (_, index) => waitingLot(id(1000 + index), 4));
const settle = () => act(async () => { for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const button = (start: string, tab = container) => [...tab.querySelectorAll("button")].find((node) => node.textContent?.startsWith(start));
async function click(start: string, tab = container) { const node = button(start, tab); if (!node) throw new Error(`no button ${start}`); await act(async () => node.click()); await settle(); }
const field = (start: string, tab = container) => [...tab.querySelectorAll("label")].find((node) => node.textContent?.startsWith(start))!.querySelector<HTMLInputElement | HTMLSelectElement>("input, select")!;
async function fill(start: string, value: string, tab = container) { await act(async () => { const node = field(start, tab);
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
async function open(title: string, tab = container) { const summary = [...tab.querySelectorAll("summary, button")].find((node) => node.textContent?.includes(title)) as HTMLElement; await act(async () => summary.click()); await settle(); }
/** Two tabs of one person: the same screen mounted twice over the same storage. */
async function tabs(data = stock()) { await act(async () => { root.render(<More initial={data} />); second.render(<More initial={data} />); }); await settle(); }
async function chooseMove(tab = container) { await open("Stock by wine", tab); await click("Show places", tab); await click("Move bottles", tab); await fill("How many", "2", tab); await fill("To", id(13), tab); }
const stored = (key: string | null) => act(async () => { window.dispatchEvent(new StorageEvent("storage", { key })); });
const offline = () => { throw new Error("offline"); };
const denied = () => Response.json({ code: "batch_denied" }, { status: 403 });
const tick = (label: string, tab = container) => act(async () => (field(label, tab) as HTMLInputElement).click());
const moveKey = `${batchKey("move", user, scope)}:${moveRequest.operationKey}`;

describe("two tabs of one person", () => {
  it("sends one move when both press at the same moment, and the other tab takes over what is waiting", async () => {
    let answer!: () => void; reply = (body) => new Promise<Response>((resolve) => { answer = () => resolve(batchAnswer(body)); });
    await tabs(); await chooseMove(); await chooseMove(other);
    await act(async () => { button("Move 2 bottles")!.click(); button("Move 2 bottles", other)!.click(); }); await settle();
    expect(posts).toHaveLength(1);
    const late = [container, other].find((tab) => tab.textContent?.includes("an earlier request, maybe from another tab, still has no answer"))!;
    expect(late).toBeDefined(); expect(button("Check again", late)).toBeDefined();
    await act(async () => answer()); await settle(); await stored(moveKey);
    expect(localStorage.length).toBe(0); expect(late.textContent).toContain("no longer on this device"); expect(posts).toHaveLength(1);
  });
  it("sends nothing from “Check again” once another tab got the answer, even before hearing of it", async () => {
    keepPendingBatch(moveRequest); await tabs();
    await click("Check again"); expect(posts).toHaveLength(1); committed.mockClear();
    await click("Check again", other);
    expect(posts).toHaveLength(1); expect(other.textContent).toContain("Nothing was sent from here. Look at the stock at both places"); expect(button("Check again", other)).toBeUndefined();
    expect(committed).toHaveBeenCalledTimes(1); expect(localStorage.length).toBe(0);
  });
  it("sends nothing when what is kept is not byte for byte what this tab shows, and shows that instead", async () => {
    keepPendingBatch(moveRequest); await tabs();
    localStorage.clear(); const next = { ...moveRequest, operationKey: id(62) } as typeof moveRequest; keepPendingBatch(next);
    await click("Check again"); expect(posts).toEqual([]); expect(button("Check again")).toBeDefined();
    await click("Check again"); expect(posts.map((body) => JSON.parse(body))).toEqual([next]);
  });
  it("hears of another tab’s request from storage, and looks again when it is shown", async () => {
    await tabs(); keepPendingBatch(moveRequest);
    await stored("something else"); expect(button("Check again")).toBeUndefined();
    await stored(moveKey); expect(button("Check again")).toBeDefined();
    localStorage.clear(); committed.mockClear();
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    expect(button("Check again")).toBeUndefined(); expect(container.textContent).toContain("no longer on this device"); expect(committed).not.toHaveBeenCalled();
  });
});

const moveForm = (tab = container) => [...tab.querySelectorAll("h5")].some((node) => node.textContent?.startsWith("Move bottles of"));
describe("one request sent from two tabs", () => {
  /** This tab's first send stays on its way until `answer` is called; the other tab has heard of it. */
  async function inFlight() {
    let answer!: (response: Response | Error) => void;
    reply = () => new Promise<Response>((resolve, reject) => { answer = (value) => value instanceof Error ? reject(value) : resolve(value); });
    await tabs(); await chooseMove(); await click("Move 2 bottles"); await stored(null); expect(posts).toHaveLength(1);
    return async (response: Response | Error) => { await act(async () => answer(response)); await settle(); };
  }
  const kept = () => JSON.parse(posts[0]) as typeof moveRequest;
  it("sends nothing from the other tab while the first send is on its way, and lets its refusal settle it", async () => {
    const answer = await inFlight(); await click("Check again", other);
    expect(posts).toHaveLength(1); expect(other.textContent).toContain("This request is being sent right now");
    await answer(denied()); expect(localStorage.length).toBe(0); expect(container.textContent).toContain("Nothing was moved");
  });
  it.each([["403", denied], ["401", () => new Response(null, { status: 401 })], ["409", () => Response.json({ code: "batch_review_required" }, { status: 409 })]] as const)("keeps the request when the first send gets %s after the other tab sent it too and lost the answer", async (_name, refusal) => {
    const answer = await inFlight(); locks.remove(); reply = offline; await click("Check again", other); expect(posts).toEqual([posts[0], posts[0]]);
    await answer(refusal());
    expect(readPendingBatch("move", user, scope)).toEqual(kept()); expect(button("Check again")).toBeDefined(); expect(container.textContent).not.toMatch(/nothing was moved/i);
    reply = (body) => batchAnswer(body, { replayed: true }); await click("Check again"); expect(container.textContent).toContain("it wasn’t recorded twice"); expect(localStorage.length).toBe(0);
  });
  it.each([["no answer", () => new Error("timed out")], ["a refusal", denied]] as const)("says another tab settled it when this one ends with %s, reads stock again and closes the form", async (_name, end) => {
    const answer = await inFlight(); locks.remove(); reply = (body) => batchAnswer(body); await click("Check again", other); expect(localStorage.length).toBe(0); committed.mockClear();
    expect(moveForm()).toBe(true); await answer(end());
    expect(container.textContent).toContain("Another tab got the answer for this request"); expect(container.textContent).not.toContain("Nothing was moved"); expect(committed).toHaveBeenCalledTimes(1); expect(moveForm()).toBe(false);
  });
  it("closes the form in a tab that only hears another tab settled the move", async () => {
    await tabs(); await chooseMove(other); keepPendingBatch(moveRequest); await stored(moveKey); expect(moveForm(other)).toBe(true);
    await click("Check again"); await stored(moveKey); expect(other.textContent).toContain("no longer on this device"); expect(moveForm(other)).toBe(false);
  });
  it("saves an answer only in its turn, and keeps the request until then", async () => {
    const answer = await inFlight(), turn = await takeStockTurn(user, scope); locks.giveUpAfter(5); await answer(await batchAnswer(posts[0]));
    await vi.waitFor(async () => { await settle(); expect(container.textContent).toContain("so it couldn’t be saved here"); });
    expect(readPendingBatch("move", user, scope)).toEqual(kept()); turn.release(); locks.giveUpAfter(null);
    reply = (body) => batchAnswer(body, { replayed: true }); await click("Check again"); expect(localStorage.length).toBe(0); expect(container.textContent).toContain("2 bottles moved to");
  });
});

describe("clearing exactly what was looked at", () => {
  const ready = async () => { keepPendingBatch(moveRequest); reply = denied; await tabs(); await click("Check again"); await tick("I looked at the stock."); };
  const ticked = () => (field("I looked at the stock.") as HTMLInputElement).checked;
  it("starts the look over when what can’t be read changes, also before this tab hears of it", async () => {
    localStorage.setItem(moveKey, "{x"); await tabs(); await tick("I looked at the stock."); expect(ticked()).toBe(true);
    localStorage.setItem(moveKey, "{y"); await stored(moveKey); expect(ticked()).toBe(false);
    await tick("I looked at the stock."); localStorage.setItem(moveKey, "{z"); await click("Clear from this device");
    expect(localStorage.getItem(moveKey)).toBe("{z"); expect(container.textContent).toContain("changed after you looked, so nothing was cleared"); expect(ticked()).toBe(false);
  });
  it("clears nothing once another tab sent the request again", async () => {
    await ready(); reply = offline; await stored(null); await click("Check again", other); await click("Clear from this device");
    expect(readPendingBatch("move", user, scope)).toEqual(moveRequest); expect(container.textContent).toContain("changed after you looked"); expect(button("Clear from this device")).toBeUndefined();
  });
  it("never says clearing changed nothing when another tab got the answer first", async () => {
    await ready(); reply = (body) => batchAnswer(body); await click("Check again", other); committed.mockClear(); await click("Clear from this device");
    expect(container.textContent).toContain("another tab got its answer or cleared it"); expect(container.textContent).not.toContain("That changed nothing in stock"); expect(committed).toHaveBeenCalledTimes(1);
  });
  it("clears only in its turn, and can be pressed again", async () => {
    await ready(); const turn = await takeStockTurn(user, scope); locks.giveUpAfter(5); await click("Clear from this device");
    await vi.waitFor(async () => { await settle(); expect(container.textContent).toContain("so nothing was cleared. Try again"); });
    expect(readPendingBatch("move", user, scope)).toEqual(moveRequest); turn.release(); locks.giveUpAfter(null);
    await tick("I looked at the stock."); await click("Clear from this device"); expect(localStorage.length).toBe(0);
  });
  it("clears nothing when the session changes while it waits", async () => {
    await ready(); const turn = await takeStockTurn(user, scope); await click("Clear from this device");
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); }); turn.release(); await settle();
    expect(readPendingBatch("move", user, scope)).toEqual(moveRequest);
  });
});

describe("a request that may never get its answer", () => {
  it("says access was removed, then lets a person who looked at the stock clear it from this device", async () => {
    keepPendingBatch(moveRequest); reply = denied; await tabs();
    expect(button("Clear from this device")).toBeUndefined();
    await click("Check again");
    expect(container.textContent).toContain("the server says your access to move bottles here was removed"); expect(readPendingBatch("move", user, scope)).toEqual(moveRequest);
    expect(container.textContent).toContain("look at the bottles in both places"); expect(button("Clear from this device")!.disabled).toBe(true);
    await tick("I looked at the stock."); await click("Clear from this device");
    expect(localStorage.length).toBe(0); expect(posts).toHaveLength(1); expect(container.textContent).toContain("Cleared from this device."); expect(button("Check again")).toBeUndefined(); expect(committed).toHaveBeenCalled();
  });
  it("offers no clearing when signing in again is enough", async () => {
    keepPendingBatch(moveRequest); reply = () => new Response(null, { status: 401 }); await tabs(); await click("Check again");
    expect(container.textContent).toContain("You’re signed out"); expect(button("Clear from this device")).toBeUndefined(); expect(button("Check again")).toBeDefined();
  });
  it("says what a refused check does and doesn’t prove", async () => {
    keepPendingBatch(moveRequest); reply = () => Response.json({ code: "batch_review_required" }, { status: 409 }); await tabs(); await click("Check again");
    expect(container.textContent).toContain("This check moved nothing. The first try could still arrive, so look at the stock at both places before you move bottles again.");
    expect(container.textContent).not.toContain("so nothing was moved"); expect(localStorage.length).toBe(0);
  });
  it("offers to clear what can’t be read, holds up only its own kind, and leaves another person’s entry alone", async () => {
    const theirs = `${batchKey("move", user, scope)}:${id(77)}`, theirRaw = JSON.stringify({ savedAt: 1, request: { ...moveRequest, actorUserId: id(99), operationKey: id(77) } });
    localStorage.setItem(moveKey, "{half"); localStorage.setItem(theirs, theirRaw);
    await tabs(stock([waitingLot(id(25), 4), waitingLot(id(27), 4)]));
    expect(container.textContent).toContain("This device can’t read a move of several bottles it saved before");
    expect(container.querySelector<HTMLButtonElement>('ul[aria-label="Received bottles to set up"] button')!.disabled).toBe(false);
    await click("Set up all 2 deliveries"); expect(posts).toHaveLength(1);
    await tick("I looked at the stock."); await click("Clear from this device");
    expect(localStorage.getItem(moveKey)).toBeNull(); expect(localStorage.getItem(theirs)).toBe(theirRaw);
    await chooseMove(); await click("Move 2 bottles"); expect(posts).toHaveLength(2);
  });
});

describe("when a new batch can’t be sent safely", () => {
  it("refuses a new one in a browser that can’t keep tabs apart, but still checks an unanswered one", async () => {
    locks.remove(); await tabs(); await chooseMove(); await click("Move 2 bottles");
    expect(posts).toEqual([]); expect(localStorage.length).toBe(0); expect(container.textContent).toContain("This browser can’t stop two tabs from sending at once");
    keepPendingBatch(moveRequest); await stored(moveKey); await click("Check again");
    expect(posts).toHaveLength(1); expect(localStorage.length).toBe(0);
  });
  it("sends nothing new without current access", async () => {
    await act(async () => root.render(<Lease allowed={false}><More initial={stock()} /></Lease>)); await settle(); await chooseMove();
    expect(button("Move 2 bottles")!.disabled).toBe(true); await click("Move 2 bottles"); expect(posts).toEqual([]);
  });
  it("says before the press how many steps a large set-up takes", async () => {
    await tabs(stock(many)); expect(container.textContent).toContain("This takes 2 separate steps, one after the other."); expect(posts).toEqual([]);
    await act(async () => root.render(<More key="few" initial={stock([waitingLot(id(25), 4), waitingLot(id(26), 4)])} />)); await settle(); expect(container.textContent).not.toContain("separate steps");
  });
});

describe("an unanswered count beside a new batch", () => {
  const request = physicalRequestSchema.parse({ version: 1, actorUserId: user, scope, operationKey: id(70), action: "begin_count", command: { version: 2, bottleIds: [], lotLocations: [{ lotId: id(21), custodyLocationId: id(12) }] } });
  const key = physicalRecoveryKey(user, scope, "count"), journal = JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "uncertain" });
  it.each([[true, "a count on this device is still waiting for an answer", 0], [false, "2 bottles moved to", 1]] as const)("holds it up only while this person can still count here (%s), and is never touched", async (count, words, sent) => {
    const inner = globalThis.fetch; localStorage.setItem(key, journal);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => url === "/api/pilot/workspaces" ? Response.json({ contexts: [{ kind: "business", tenantId: scope.tenantId, tenantName: "Business", venueId: scope.venueId, venueName: "Venue",
      capabilities: { receive: true, correct: false, service: true, count, collection: false } }] }) : inner(url, init)));
    await act(async () => root.render(<VenueAccessProvider><More initial={stock()} /></VenueAccessProvider>)); await settle(); await chooseMove(); await click("Move 2 bottles");
    expect(container.textContent).toContain(words); expect(posts).toHaveLength(sent); expect(localStorage.getItem(key)).toBe(journal);
  });
});

describe("a count beside an unanswered set-up", () => {
  const begin = vi.fn(), waiting = stock([waitingLot(id(25), 4), waitingLot(id(26), 4)]), planKey = countPlanKey(user, scope);
  const planner = () => act(async () => root.render(<CountSlicePlanner data={waiting} disabled={false} begin={begin} />));
  const review = () => act(async () => container.querySelector<HTMLInputElement>("input[data-count-slice-review]")!.click());
  beforeEach(() => begin.mockClear());
  it("keeps Start counting off, and never calls the waiting deliveries not set up", async () => {
    await planner(); await review(); expect(button("Start counting")!.disabled).toBe(false);
    keepPendingBatch(setupRequest); await click("Start counting"); expect(begin).not.toHaveBeenCalled(); expect(container.textContent).toContain("so a count can’t start yet"); expect(button("Check again")).toBeDefined();
    const entry = Object.entries({ ...localStorage }).find(([key]) => key.startsWith(batchKey("setup", user, scope)))!;
    localStorage.removeItem(entry[0]); await stored(entry[0]); expect(container.textContent).not.toContain("so a count can’t start yet"); localStorage.setItem(...entry);
    await stored(`${batchKey("setup", user, scope)}:${setupRequest.operationKey}`);
    expect(button("Start counting")!.disabled).toBe(true); expect(container.textContent).toContain("so a count can’t start yet");
    expect(container.textContent).toContain("Waiting for an answer: these bottles may be set up already."); expect(container.textContent).not.toContain("Not set up yet");
  });
  it("changes the plan only in its turn, says so otherwise, and can be pressed again", async () => {
    await planner(); const turn = await takeStockTurn(user, scope); locks.giveUpAfter(5); await review();
    await vi.waitFor(async () => { await settle(); expect(container.textContent).toContain("so the plan wasn’t changed"); }); expect(button("Start counting")!.disabled).toBe(true);
    turn.release(); locks.giveUpAfter(null); await review(); await settle(); expect(button("Start counting")!.disabled).toBe(false); expect(container.textContent).not.toContain("so the plan wasn’t changed");
  });
  it("never calls a place empty while its deliveries wait for an answer", async () => {
    const empty = "No bottles set up one by one in this place."; await tabs({ ...waiting, bottles: [] }); await open("Stock by wine"); await click("Show places"); expect(container.textContent).toContain(empty);
    keepPendingBatch(setupRequest); await stored(null); expect(container.textContent).toContain("waiting for an answer"); expect(container.textContent).not.toContain(empty);
  });
  it("keeps the plan a starting count was sent from, with its key and its places", async () => {
    reply = offline; await planner(); await review(); await click("Set up 2 deliveries");
    const before = localStorage.getItem(planKey)!, slice = readCountPlan(localStorage, user, scope).plan!.slices[0];
    const request = { version: 1, actorUserId: user, scope, operationKey: slice.beginOperationKey, action: "begin_count", command: slice.selector } as Parameters<typeof canonicalPhysicalRequest>[0];
    const journalKey = physicalRecoveryKey(user, scope, "count"), journal = JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "uncertain" });
    localStorage.setItem(journalKey, journal);
    reply = (body) => batchAnswer(body, { replayed: true }); fresh = stock([{ ...waitingLot(id(25), 4), materializedCount: 4 }, { ...waitingLot(id(26), 4), materializedCount: 4 }]);
    await click("Check again");
    expect(readPendingBatch("setup", user, scope)).toBeNull(); expect(container.textContent).toContain("the count couldn’t be planned yet");
    expect(localStorage.getItem(planKey)).toBe(before); expect(localStorage.getItem(journalKey)).toBe(journal);
  });
});

describe("stock shown page by page", () => {
  it("starts over once a waiting batch gets its answer", async () => {
    keepPendingBatch(moveRequest); const inner = globalThis.fetch; let pages = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (url.startsWith("/api/pilot/places/batch")) return inner(url, init);
      if (url.includes("mode=paged")) { pages++; return new Response(null, { status: 503 }); }
      return Response.json({ code: "stock_too_large", message: "Too many records.", actorUserId: user, scope }, { status: 413 }); }));
    await act(async () => root.render(<StockWorkspaceLoader initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} preserveOnRefresh>{() => null}</StockWorkspaceLoader>)); await settle();
    const before = pages; expect(before).toBeGreaterThan(0); await click("Check again");
    expect(container.textContent).toContain("2 bottles moved to"); expect(pages).toBeGreaterThan(before);
  });
});
