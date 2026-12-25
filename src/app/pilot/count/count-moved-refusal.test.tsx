import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { countFormKey, freshCountForm, readCountForm, saveCountForm } from "@/domains/custody/count-form";
import type { CountSession } from "@/domains/custody/count-session";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { CountClient } from "./count-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

/** What the person sees when the database refuses a count that can no longer be true (0191). */
const user = id(90), PLACE_ID = id(31), LOT = id(202);
const identity = { wineId: bottle.wineId, packageId: id(41), producerName: "Producer", wineName: "Wine", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const stock: StockWorkspace = { actorUserId: user, scope, context: { businessName: "Business A", venueName: "Venue A" },
  bottles: [{ bottle: { ...bottle, bottleId: id(301), lotId: LOT, status: "sealed" as const, remainingMl: 750, stateVersion: 0 }, custodyLocationId: PLACE_ID, locationLabel: "Rack", identity }],
  lots: [{ lotId: LOT, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: PLACE_ID, locationLabel: "Rack", packageCount: 6,
    packageVolumeMl: 750, materializedCount: 1, identity, receivedAt: "2026-11-01T10:00:00Z" }] };
const session: CountSession = { version: 1, kind: "count_session", sessionId: id(50), operationKey: id(51), scope, cutoff: "2026-12-11T23:00:00Z", bottles: [],
  lots: [{ lotId: LOT, custodyLocationId: PLACE_ID, packageCount: 6, postingVersion: 2 }],
  display: { bottles: [], lots: [{ lotId: LOT, custodyLocationId: PLACE_ID, locationLabel: "Rack", wineName: "Wine" }] } };
const LINE = `lot:${LOT}:${PLACE_ID}`;
const SAVED = `${LOT}:${PLACE_ID}`;
const WORDS = {
  PHYSICAL_COUNT_STOCK_MOVED: "Not recorded: stock of this wine at this place changed after you started counting, for example a delivery was entered. Press Discard and reload stock, then Clear this closed count, and count it again.",
  PHYSICAL_COUNT_STALE_CUTOFF: "Not recorded: something in this count changed after you started counting. Press Discard and reload stock, then Clear this closed count, and count it again.",
  PHYSICAL_COUNT_SUPERSEDED: "Not recorded: a newer count of this delivery at this place was recorded after you started. Press Discard and reload stock, then Clear this closed count, and count it again.",
  PHYSICAL_COUNT_DELIVERY_REVERSED: "Not recorded: a delivery in this count was taken back or replaced, so bottles can’t be added to it. Press Discard and reload stock, then Clear this closed count, and count what is on the shelf.",
} as const;
const roots: Root[] = [];
let sent: string[] = [], answer: Response;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, input: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(input)).digest()).buffer } });
  localStorage.clear(); sent = [];
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(stock);
    sent.push(String(init.body)); return answer.clone();
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals(); });

async function open() {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
  return container;
}
async function recordEight() {
  saveCountForm(localStorage, freshCountForm(user, session));
  const container = await open();
  const input = container.querySelector<HTMLInputElement>(`input[data-count-key="${LINE}"]`)!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "8"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => container.querySelector<HTMLInputElement>(`input[data-count-review-key="${LINE}"]`)!.click());
  await act(async () => button(container, "Record count").click());
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise(r => setTimeout(r, 10)); });
  return container;
}
const button = (container: ParentNode, text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text)!;

describe("a count the database refuses because stock moved or a newer count stands", () => {
  it.each(Object.entries(WORDS))("%s: says why, is not left waiting to be sent again, and can be discarded", async (code, words) => {
    answer = Response.json({ code, message: "x" }, { status: 409 });
    const container = await recordEight();
    expect(sent).toHaveLength(1);
    expect(container.textContent).toContain(words);
    expect(button(container, "Check and send again")).toBeUndefined();
    expect(button(container, "Discard and reload stock").disabled).toBe(false);
    await act(async () => button(container, "Discard and reload stock").click());
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise(r => setTimeout(r, 10)); });
    expect(button(container, "Clear this closed count").disabled).toBe(false);
    expect(button(container, "Check and send again")).toBeUndefined();
    // The old session can never be recorded: its lines can't be ticked or changed again, also after a reload, and nothing sends it.
    expect(button(container, "Record count")).toBeUndefined();
    expect(container.querySelector<HTMLInputElement>(`input[data-count-review-key="${LINE}"]`)!.disabled).toBe(true);
    expect(container.querySelector<HTMLInputElement>(`input[data-count-key="${LINE}"]`)!.disabled).toBe(true);
    const kept = () => readCountForm(localStorage, user, scope)?.sealedTargets[SAVED];
    expect(container.querySelector<HTMLInputElement>(`input[data-count-key="${LINE}"]`)!.value).toBe("8");
    expect(kept()).toBe("8");
    const reloaded = await open();
    expect(reloaded.querySelector<HTMLInputElement>(`input[data-count-key="${LINE}"]`)!.value).toBe("8");
    expect(kept()).toBe("8");
    expect(button(reloaded, "Record count")).toBeUndefined();
    expect(button(reloaded, "Clear this closed count").disabled).toBe(false);
    await act(async () => button(container, "Clear this closed count").click());
    expect(button(container, "Record count")).toBeUndefined();
    expect(container.textContent).toContain("Count cleared. Start a new count when you’re ready.");
    expect(sent).toHaveLength(1);
  });
  it("can still be discarded after a tick is taken off a refused count", async () => {
    answer = Response.json({ code: "PHYSICAL_COUNT_STOCK_MOVED", message: "x" }, { status: 409 });
    const container = await recordEight();
    await act(async () => container.querySelector<HTMLInputElement>(`input[data-count-review-key="${LINE}"]`)!.click());
    expect(container.querySelector<HTMLInputElement>(`input[data-count-review-key="${LINE}"]`)!.checked).toBe(false);
    expect(button(container, "Discard and reload stock").disabled).toBe(false);
  });
  it("keeps the sent numbers when another tab changed the form after the refusal", async () => {
    answer = Response.json({ code: "PHYSICAL_COUNT_STOCK_MOVED", message: "x" }, { status: 409 });
    const container = await recordEight(), saved = readCountForm(localStorage, user, scope)!;
    expect(saveCountForm(localStorage, { ...saved, sealedTargets: { ...saved.sealedTargets, [SAVED]: "5" } })).toBe(true);
    const before = { ...localStorage };
    await act(async () => button(container, "Discard and reload stock").click());
    expect({ ...localStorage }).toEqual(before);
    expect(container.textContent).toContain("so nothing was discarded. Reload the page.");
    expect(button(container, "Discard and reload stock")).toBeDefined();
    // After the reload the sent numbers can be put back, and the count is then discarded as usual.
    const reloaded = await open();
    expect(button(reloaded, "Discard and reload stock").disabled).toBe(true);
    await act(async () => button(reloaded, "Bring back the sent numbers to check").click());
    expect(readCountForm(localStorage, user, scope)?.sealedTargets[SAVED]).toBe("8");
    expect(button(reloaded, "Discard and reload stock").disabled).toBe(false);
    await act(async () => button(reloaded, "Discard and reload stock").click());
    expect(button(reloaded, "Clear this closed count").disabled).toBe(false);
    expect(readCountForm(localStorage, user, scope)?.sealedTargets[SAVED]).toBe("8");
  });
  it("keeps the refusal, the last copy of the numbers, while the saved form can't be read", async () => {
    answer = Response.json({ code: "PHYSICAL_COUNT_STOCK_MOVED", message: "x" }, { status: 409 });
    await recordEight();
    localStorage.setItem(countFormKey(user, scope), "{");
    const before = { ...localStorage }, reloaded = await open(), discard = button(reloaded, "Discard and reload stock");
    expect(discard.disabled).toBe(true);
    await act(async () => discard.click());
    expect({ ...localStorage }).toEqual(before);
  });
  it("can't be sent again while a tick is missing on a count that wasn't answered", async () => {
    answer = Response.json({ code: "PHYSICAL_SOMETHING_ELSE", message: "x" }, { status: 409 });
    const container = await recordEight();
    expect(button(container, "Check and send again").disabled).toBe(false);
    await act(async () => container.querySelector<HTMLInputElement>(`input[data-count-review-key="${LINE}"]`)!.click());
    expect(button(container, "Check and send again").disabled).toBe(true);
  });
  it("leaves a count with an unknown refusal waiting, so the words above come only from their codes", async () => {
    answer = Response.json({ code: "PHYSICAL_SOMETHING_ELSE", message: "x" }, { status: 409 });
    const container = await recordEight();
    for (const words of Object.values(WORDS)) expect(container.textContent).not.toContain(words);
    expect(button(container, "Check and send again")).toBeDefined();
  });
});
