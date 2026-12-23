import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { countFormKey, freshCountForm, readCountForm, saveCountForm } from "@/domains/custody/count-form";
import { countPlanSchema, type CountPlan } from "@/domains/custody/count-plan";
import { countPlanKey, readCountPlan } from "@/domains/custody/count-plan-recovery";
import { canonicalCountSessionPayload, type CountSession } from "@/domains/custody/count-session";
import { canonicalPhysicalRequest, physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { CountClient } from "./count-client";
import { countReviewKey, retainCountReviewSnapshot } from "./count-progress";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const user = id(90), RACK = id(31);
const identity = { wineId: bottle.wineId, packageId: id(41), producerName: "Producer", wineName: "Wine", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
// The earlier version filled each part with 100 lots in id order, so the newest delivery of the first wine landed in part 2.
const FIRST = { lot: id(201), count: 3, identity, receivedAt: "2026-12-10T10:00:00Z" }, LAST = { lot: id(999), count: 6, identity, receivedAt: "2026-11-01T10:00:00Z" };
const LOTS = [FIRST, ...Array.from({ length: 99 }, (_, i) => ({ lot: id(300 + i), count: 1, identity: { ...identity, packageId: id(5000 + i), wineName: `Wine ${i}` }, receivedAt: "2026-10-01T10:00:00Z" })), LAST];
const stock: StockWorkspace = { actorUserId: user, scope, context: { businessName: "Business A", venueName: "Venue A" },
  bottles: LOTS.map(({ lot, identity }, i) => ({ bottle: { ...bottle, bottleId: id(7000 + i), lotId: lot, status: "sealed" as const, remainingMl: 750, stateVersion: 0 }, custodyLocationId: RACK, locationLabel: "Rack", identity })),
  lots: LOTS.map(({ lot, count, identity, receivedAt }) => ({ lotId: lot, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: RACK, locationLabel: "Rack",
    packageCount: count, packageVolumeMl: 750, materializedCount: 1, identity, receivedAt })) };
const PART = LOTS.slice(0, 100), selector = (lots: typeof LOTS) => ({ version: 2 as const, bottleIds: [], lotLocations: lots.map(({ lot }) => ({ lotId: lot, custodyLocationId: RACK })) });
// Written out as the earlier version saved it: ordered by id, 100 to a part, with two deliveries of one wine at one place in two parts.
const PLAN: CountPlan = { version: 1, actorUserId: user, scope, observedAt: "2026-12-11T06:00:00Z", currentIndex: 0,
  targets: LOTS.map(({ lot, count, identity }) => ({ key: `lot:${lot}:${RACK}`, kind: "lot", bottleId: null, lotId: lot, custodyLocationId: RACK, label: `Rack · ${identity.wineName}`, quantity: count,
    disposition: "planned", reason: "Sealed lot/location: count whole packages" })),
  slices: [{ index: 0, selector: selector(PART), beginOperationKey: id(51), countOperationKey: id(52), sessionId: id(50), status: "active", reviewed: true },
    { index: 1, selector: selector([LAST]), beginOperationKey: id(53), countOperationKey: id(54), sessionId: null, status: "planned", reviewed: false }] };
const SESSION: CountSession = { version: 2, kind: "count_session", sessionId: id(50), operationKey: id(51), scope, cutoff: "2026-12-11T06:05:00Z", replayed: false, selector: selector(PART),
  bottles: [], lots: PART.map(({ lot, count }) => ({ lotId: lot, custodyLocationId: RACK, packageCount: count, postingVersion: 2 })),
  display: { bottles: [], lots: PART.map(({ lot, identity }) => ({ lotId: lot, custodyLocationId: RACK, locationLabel: "Rack", wineName: identity.wineName })) } };
const roots: Root[] = [];
let sent: PhysicalRequest[] = [];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, input: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(input)).digest()).buffer } });
  localStorage.clear(); sent = [];
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(stock);
    const request = physicalRequestSchema.parse(JSON.parse(String(init.body))); sent.push(request);
    if (request.action !== "count") throw new Error("only the count is answered here");
    return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
      receipt: { version: 2, kind: "physical_count", ...scope, sessionId: SESSION.sessionId, operationKey: request.operationKey, canonicalPayload: canonicalCountSessionPayload(request.command), replayed: false, entries: [],
        sealedEntries: request.command.sealedEntries.map((entry, i) => ({ entryOrdinal: i, eventId: id(70 + i), lotId: entry.lotId, custodyLocationId: entry.custodyLocationId, packageCount: entry.targetPackages,
          postingVersion: entry.expectedPostingVersion + (entry.targetPackages === entry.expectedPackages ? 0 : 1) })) } });
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals(); });

it("finishes a part of a plan saved in the old order, says what the other part holds, and starts that part with its saved key", async () => {
  expect(countPlanSchema.parse(PLAN)).toEqual(PLAN);
  localStorage.setItem(countPlanKey(user, scope), JSON.stringify(PLAN));
  saveCountForm(localStorage, { ...freshCountForm(user, SESSION), sealedTargets: Object.fromEntries(PART.map(({ lot, count }) => [`${lot}:${RACK}`, String(lot === FIRST.lot ? 2 : count)])) });
  const form = readCountForm(localStorage, user, scope)!; retainCountReviewSnapshot(localStorage, form, PART.map(({ lot }) => `lot:${lot}:${RACK}`), true);
  const keys = [countPlanKey(user, scope), countFormKey(user, scope), countReviewKey(form)], before = keys.map(key => localStorage.getItem(key));
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
  const press = async (text: string) => { const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text)!; expect(found?.disabled, text).toBe(false); await act(async () => found.click()); };

  expect(before.every(Boolean)).toBe(true); expect(keys.map(key => localStorage.getItem(key))).toEqual(before);
  expect(container.querySelector<HTMLInputElement>(`input[data-count-key="lot:${FIRST.lot}:${RACK}"]`)!.value).toBe("2");
  expect(container.querySelector("[data-count-outside]")!.textContent).toContain("6 sealed bottles of this wine here from 1 other delivery not in this count.");
  // The earlier version didn't save what stood outside the count when a line was ticked, so each line is looked at once more.
  expect([...container.querySelectorAll("button")].find(item => item.textContent?.trim() === "Record count")?.disabled).toBe(true);
  await act(async () => { for (const input of container.querySelectorAll<HTMLInputElement>("input[data-count-review-key]")) if (!input.checked) input.click(); });
  await press("Record count");
  expect(sent).toHaveLength(1); expect(sent[0].operationKey).toBe(id(52));
  expect(sent[0].action === "count" && sent[0].command.sealedEntries.map(entry => [entry.lotId, entry.expectedPackages, entry.targetPackages])).toEqual(PART.map(({ lot, count }) => [lot, count, lot === FIRST.lot ? 2 : count]));
  await press("Start another count");
  expect(readCountPlan(localStorage, user, scope).plan).toMatchObject({ currentIndex: 1, slices: [{ status: "complete" }, { status: "planned", beginOperationKey: id(53), countOperationKey: id(54) }] });
  expect(container.textContent).toContain("Part 2 of 2 · 1 line · ready to start");
  await act(async () => container.querySelector<HTMLInputElement>("input[data-count-slice-review]")!.click());
  await press("Start counting (1 line)");
  expect(sent).toHaveLength(2); expect(sent[1]).toMatchObject({ action: "begin_count", operationKey: id(53), command: selector([LAST]) });
});
