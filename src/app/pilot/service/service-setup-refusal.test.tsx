import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalPhysicalRequest, type PhysicalRequest } from "@/domains/custody/physical-request";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { ServiceClient } from "./service-client";

const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year" as const, vintageYear: 2021, volumeMl: bottle.capturedCapacityMl };
const stockWith = (packageCount: number | null): StockWorkspace => ({ actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" },
  bottles: [{ bottle, custodyLocationId: id(15), locationLabel: "Bin A5", identity }],
  lots: packageCount === null ? [] : [{ lotId: id(40), tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(15), locationLabel: "Bin A5",
    packageVolumeMl: bottle.capturedCapacityMl, packageCount, materializedCount: 0, identity }] });
const journalKey = physicalRecoveryKey(id(90), scope, "service");
const refused = () => Response.json({ code: "PHYSICAL_LOT_UNAVAILABLE" }, { status: 409 });
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
});
async function leave() { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; }
afterEach(async () => { await leave(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function open() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
  return container;
}
const find = (container: ParentNode, text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text);
async function startPour(container: ParentNode) {
  await act(async () => pour(container).click());
  const amount = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(amount, "125"); amount.dispatchEvent(new Event("input", { bubbles: true })); });
}
async function click(container: ParentNode, text: string) { const found = find(container, text); if (!found) throw new Error(`Missing button ${text}`); await act(async () => found.click()); }
const lastEntry = (container: ParentNode) => container.querySelector('[aria-label="Last entry"]')!;
const pour = (container: ParentNode) => container.querySelector<HTMLButtonElement>(`[data-bottle-id="${bottle.bottleId}"] [data-bottle-action="pour"]`)!;
/** Stock lists the delivery until the server has refused it, as it would once someone else has used it. */
function serve(answer: () => Response) {
  let asked = false;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(stockWith(asked ? null : 2));
    asked = true; return answer();
  }));
}

describe("a delivery the server won't set up", () => {
  it("says why in plain words, and a discard gives Service back", async () => {
    serve(refused);
    let container = await open(); await click(container, "Set up 2 bottles");
    await vi.waitFor(() => expect(find(lastEntry(container), "Discard and reload stock")?.disabled).toBe(false));
    expect(lastEntry(container).textContent).toContain("This setup was refused and added no bottles: these bottles can’t be set up here, or there are more than 1,000 in one delivery.");
    expect(lastEntry(container).textContent).not.toContain("stock changed"); expect(find(lastEntry(container), "Check and send again")).toBeUndefined();
    expect(pour(container).disabled).toBe(true);
    // The sentence isn't saved, so after a reload the heading stands alone and must hold for both causes.
    await leave(); container = await open();
    expect(lastEntry(container).textContent).toBe("Not recorded: this entry was refusedDiscard and reload stock");
    await click(container, "Discard and reload stock");
    await vi.waitFor(() => expect(pour(container).disabled).toBe(false));
    expect(localStorage.getItem(journalKey)).toBeNull();
    expect(find(container, "Set up 2 bottles")).toBeUndefined();
  });
  it("releases a device that was already stuck on such a setup", async () => {
    const request: PhysicalRequest = { version: 1, actorUserId: id(90), scope, operationKey: id(20), action: "materialize", command: { version: 1, lotId: id(40) } };
    localStorage.setItem(journalKey, JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "uncertain" }));
    serve(refused);
    const container = await open(); await click(container, "Check and send again");
    await vi.waitFor(() => expect(find(lastEntry(container), "Discard and reload stock")?.disabled).toBe(false));
    await click(container, "Discard and reload stock");
    await vi.waitFor(() => expect(pour(container).disabled).toBe(false));
  });
  it.each(["PHYSICAL_UNAVAILABLE", "PHYSICAL_LOT_UNAVAILABLE"])("keeps a setup unanswered after a 503, also one that names %s", async code => {
    serve(() => Response.json({ code }, { status: 503 }));
    const container = await open(); await click(container, "Set up 2 bottles");
    await vi.waitFor(() => expect(find(lastEntry(container), "Check and send again")?.disabled).toBe(false));
    expect(find(lastEntry(container), "Discard and reload stock")).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(journalKey)!).status).toBe("uncertain");
  });
});
it.each([[1000, true], [1001, false]])("a delivery of %i bottles is offered for setup: %s", async (count, offered) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(stockWith(count))));
  const container = await open(), item = container.querySelector('[aria-label="Received bottles to set up"] li')!;
  expect(item.textContent).toContain(`${count} bottles`);
  expect(!!find(item, `Set up ${count} bottles`)).toBe(offered);
  expect(item.textContent!.includes("This delivery is too large to set up here. The most is 1,000 bottles.")).toBe(!offered);
});
it.each([[1000, true], [1001, false]])("asks to finish the bottle entry first only when that frees a setup button: %i bottles, %s", async (count, asked) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(stockWith(count))));
  const container = await open(); await startPour(container);
  expect(container.textContent!.includes("Finish or clear the bottle entry above first.")).toBe(asked);
});
