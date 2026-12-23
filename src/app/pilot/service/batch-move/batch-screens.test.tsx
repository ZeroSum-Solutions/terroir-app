import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { batchAnswer, moveRequest, stock, waitingLot } from "@/domains/custody/batch-move.test-helper";
import { batchRequestSchema } from "@/domains/custody/batch-move";
import { keepPendingBatch, readPendingBatch } from "@/domains/custody/batch-move.recovery";
import { countPlanKey, readCountPlan } from "@/domains/custody/count-plan-recovery";
import { id, scope, user, workspace } from "@/domains/custody/venue-place.fixtures.test-helper";
import { CountSlicePlanner } from "../../count/count-slice-planner";
import { ServiceMore } from "../service-more-sections";

vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
  const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); };
return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });

type Reply = (body: string) => Response | Promise<Response>;
let root: Root, container: HTMLDivElement, places = workspace, reply: Reply, fresh = stock(), posts: string[];
beforeEach(() => {
  localStorage.clear(); places = workspace; reply = (body) => batchAnswer(body); fresh = stock(); posts = [];
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/pilot/places/batch")) { posts.push(String(init?.body)); return reply(String(init?.body)); }
    return Response.json(url.startsWith("/api/pilot/places") ? places : fresh);
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const button = (start: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.startsWith(start));
async function click(start: string) { const node = button(start); if (!node) throw new Error(`no button ${start}`); await act(async () => node.click()); await settle(); }
const field = (start: string) => [...container.querySelectorAll("label")].find((node) => node.textContent?.startsWith(start))!.querySelector<HTMLInputElement | HTMLSelectElement>("input, select")!;
async function fill(start: string, value: string) { await act(async () => { const node = field(start);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value")!.set!.call(node, value); node.dispatchEvent(new Event(node.tagName === "SELECT" ? "change" : "input", { bubbles: true })); }); }
const committed = vi.fn();
function More({ initial, locked = false }: { initial: ReturnType<typeof stock>; locked?: boolean }) {
  const [data, setData] = useState(initial);
  return <ServiceMore data={data} canAct viewOnly={false} setupLots={data.lots.filter((lot) => lot.materializedCount === 0)} setupDisabled={locked} setupHint="" onPrepare={vi.fn()}
    places={{ selected: null, choices: null, onChoose: vi.fn(), refText: (value: string) => value, getServiceWork: () => ({ state: "clear" }) as never, locked, lockedHint: locked ? "Finish the pour first." : "",
      onCommitted: () => { committed(); setData(fresh); }, onDirty: vi.fn(), needsAttention: false } as never} />;
}
async function open(title: string) { const summary = [...container.querySelectorAll("summary, button")].find((node) => node.textContent?.includes(title)) as HTMLElement; await act(async () => summary.click()); await settle(); }
async function openMove(locked = false) {
  await act(async () => root.render(<More initial={stock()} locked={locked} />)); await settle();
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
    expect(batchRequestSchema.parse(JSON.parse(posts[0]))).toEqual({ ...moveRequest, operationKey: expect.any(String) });
    expect(container.textContent).toContain("2 bottles moved to");
    expect(committed).toHaveBeenCalled(); expect(localStorage.length).toBe(0);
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
