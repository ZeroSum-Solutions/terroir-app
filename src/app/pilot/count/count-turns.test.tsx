import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { moveRequest, setupRequest, stock } from "@/domains/custody/batch-move.test-helper";
import { keepPendingBatch } from "@/domains/custody/batch-move.recovery";
import { countPlanKey, readCountPlan } from "@/domains/custody/count-plan-recovery";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { takeStockTurn } from "@/domains/custody/stock-turn";
import { installTestLocks } from "@/domains/custody/stock-turn.test-helper";
import { scope, user } from "@/domains/custody/venue-place.fixtures.test-helper";
import { CountClient } from "./count-client";

vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
  const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); };
return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });

/** This screen is one tab. The test plays the other one: it takes the turn, and writes what that tab would. */
const planKey = countPlanKey(user, scope), journalKey = physicalRecoveryKey(user, scope, "count");
let root: Root, container: HTMLDivElement, locks: ReturnType<typeof installTestLocks>, posts: string[], answer: (body: string) => Response;
const digest = async (_name: string, bytes: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(bytes)).digest()).buffer;
beforeEach(async () => {
  localStorage.clear(); locks = installTestLocks(); posts = []; answer = () => { throw new Error("offline"); };
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest } });
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => { if (init?.method !== "POST") return Response.json(stock([])); posts.push(String(init.body)); return answer(String(init.body)); }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />)); await settle();
  await act(async () => container.querySelector<HTMLInputElement>("input[data-count-slice-review]")!.click()); await settle();
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); expect(locks.held()).toEqual([]); locks.remove(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const settle = (ms = 0) => act(async () => { for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, turn ? 0 : ms)); });
const button = (start: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.startsWith(start))!;
const click = async (start: string) => { await act(async () => button(start).click()); await settle(); };
const refuse = (kind: string) => (body: string) => { const request = physicalRequestSchema.parse(JSON.parse(body));
  return Response.json({ code: kind === "stale" ? "PHYSICAL_COUNT_STALE_CUTOFF" : "PHYSICAL_OPERATION_CONFLICT", actorUserId: user, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request) }, { status: 409 }); };

describe("starting a count beside another tab", () => {
  it("keeps and sends nothing until it has the turn, and nothing at all once the plan changed meanwhile", async () => {
    const turn = await takeStockTurn(user, scope); await click("Start counting");
    expect(localStorage.getItem(journalKey)).toBeNull(); expect(posts).toEqual([]);
    const plan = readCountPlan(localStorage, user, scope).plan!, changed = JSON.stringify({ ...plan, slices: plan.slices.map((slice) => ({ ...slice, beginOperationKey: randomUUID() })) });
    localStorage.setItem(planKey, changed); await act(async () => turn.release()); await settle();
    expect(localStorage.getItem(journalKey)).toBeNull(); expect(posts).toEqual([]); expect(localStorage.getItem(planKey)).toBe(changed);
  });
  it.each([["set-up", setupRequest, "A set-up of deliveries has no answer yet"], ["move", moveRequest, "A move of several of these bottles has no answer yet"]] as const)("sends nothing when a %s was sent while it was getting ready, and says why", async (_name, batch, words) => {
    let ready!: () => void; const hold = new Promise<void>((resolve) => { ready = resolve; });
    vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (name, bytes) => { await hold; return digest(name as string, bytes as ArrayBuffer); });
    await click("Start counting"); keepPendingBatch(batch); await act(async () => ready()); await settle();
    expect(localStorage.getItem(journalKey)).toBeNull(); expect(posts).toEqual([]); expect(container.textContent).toContain(words);
  });
  it("says when another tab keeps the turn, and can be pressed again", async () => {
    const turn = await takeStockTurn(user, scope); locks.giveUpAfter(5); await click("Start counting"); await settle(20);
    expect(posts).toEqual([]); expect(localStorage.getItem(journalKey)).toBeNull(); expect(container.textContent).toContain("Another tab is sending something, so nothing was sent.");
    turn.release(); locks.giveUpAfter(null); await click("Start counting"); expect(posts).toHaveLength(1);
  });
  it("still starts in a browser without locks", async () => {
    locks.remove(); await click("Start counting"); expect(posts).toHaveLength(1); expect(JSON.parse(localStorage.getItem(journalKey)!).status).toBe("uncertain");
  });
  it.each(["stale", "conflict"])("keeps a refused start (%s) until it has the turn again, both for its answer and for discarding it", async (kind) => {
    let turn!: Awaited<ReturnType<typeof takeStockTurn>>; const status = () => (JSON.parse(localStorage.getItem(journalKey) ?? "null") as { status: string } | null)?.status;
    const inner = globalThis.fetch; vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (init?.method === "POST") { turn = await takeStockTurn(user, scope); locks.giveUpAfter(5); } return inner(url, init); }));
    answer = refuse(kind); await click("Start counting"); await settle(60);
    expect(status()).toBe("uncertain"); expect(container.textContent).toContain("the answer couldn’t be saved"); expect(button("Check and send again").disabled).toBe(false);
    turn.release(); locks.giveUpAfter(null); vi.stubGlobal("fetch", inner); await click("Check and send again"); expect(status()).toBe(kind);
    const before = localStorage.getItem(planKey); turn = await takeStockTurn(user, scope); locks.giveUpAfter(5); await click("Discard"); await settle(60);
    expect(status()).toBe(kind); expect(localStorage.getItem(planKey)).toBe(before); expect(container.textContent).toContain("so nothing was discarded");
    turn.release(); locks.giveUpAfter(null); await click("Discard"); expect(localStorage.getItem(journalKey)).toBeNull(); expect(readCountPlan(localStorage, user, scope).plan!.slices[0].status).toBe("rejected");
  });
});
