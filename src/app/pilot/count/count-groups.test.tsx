import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { countFormKey, freshCountForm, readCountForm, saveCountForm } from "@/domains/custody/count-form";
import { createCountPlan } from "@/domains/custody/count-plan";
import { countPlanKey, saveCountPlan } from "@/domains/custody/count-plan-recovery";
import { countSessionCommandSchema, type CountSession } from "@/domains/custody/count-session";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { CountClient } from "./count-client";
import { identityText } from "./count-groups";
import { countReviewKey, readCountReviews, retainCountReview } from "./count-progress";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const user = id(90), PLACE_ID = id(31);
const wine = (packageId: string, vintageYear: number) => ({ wineId: bottle.wineId, packageId, producerName: "Producer", wineName: "Wine", vintageKind: "year" as const, vintageYear, volumeMl: 750 });
const V2021 = wine(id(41), 2021), V2019 = wine(id(42), 2019), NONE = wine(id(43), 2015);
// The higher lot id is the older delivery, so an order by id would spread a difference the wrong way.
const LOTS = [{ lot: id(201), expected: 3, identity: V2021, receivedAt: "2026-12-10T10:00:00Z" }, { lot: id(202), expected: 6, identity: V2021, receivedAt: "2026-11-01T10:00:00Z" },
  { lot: id(203), expected: 4, identity: V2019, receivedAt: "2026-10-01T10:00:00Z" }, { lot: id(204), expected: 0, identity: NONE, receivedAt: "2026-10-01T10:00:00Z" }];
const stock: StockWorkspace = { actorUserId: user, scope, context: { businessName: "Business A", venueName: "Venue A" },
  bottles: LOTS.map(({ lot, identity }, i) => ({ bottle: { ...bottle, bottleId: id(300 + i), lotId: lot, status: "sealed" as const, remainingMl: 750, stateVersion: 0 }, custodyLocationId: PLACE_ID, locationLabel: "Rack", identity })),
  lots: LOTS.map(({ lot, expected, identity, receivedAt }) => ({ lotId: lot, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: PLACE_ID,
    locationLabel: "Rack", packageCount: expected, packageVolumeMl: 750, materializedCount: 1, identity, receivedAt })) };
const session: CountSession = { version: 1, kind: "count_session", sessionId: id(50), operationKey: id(51), scope, cutoff: "2026-12-11T23:00:00Z", bottles: [],
  lots: LOTS.map(({ lot, expected }) => ({ lotId: lot, custodyLocationId: PLACE_ID, packageCount: expected, postingVersion: 2 })),
  display: { bottles: [], lots: LOTS.map(({ lot }) => ({ lotId: lot, custodyLocationId: PLACE_ID, locationLabel: "Rack", wineName: "Wine" })) } };
const target = (lot: string) => `${lot}:${PLACE_ID}`, key = (lot: string) => `lot:${target(lot)}`;
const GROUP = key(id(201)), OTHER = key(id(203)), ZERO = key(id(204));
const roots: Root[] = [];
let sent: string[] = [], current = stock;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, input: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(input)).digest()).buffer } });
  localStorage.clear(); sent = []; current = stock;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(current);
    sent.push(String(init.body)); throw new Error("no answer");
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals(); });

async function mount() {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />)); return container;
}
async function open() { saveCountForm(localStorage, freshCountForm(user, session)); return mount(); }
const input = (container: ParentNode, line: string) => container.querySelector<HTMLInputElement>(`input[data-count-key="${line}"]`)!;
const tick = (container: ParentNode, line: string) => container.querySelector<HTMLInputElement>(`input[data-count-review-key="${line}"]`)!;
const click = (element: HTMLElement) => act(async () => element.click());
const button = (container: ParentNode, text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text)!;
async function type(element: HTMLInputElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); }); }
const saved = () => readCountForm(localStorage, user, scope)!;
const targets = () => LOTS.map(({ lot }) => saved().sealedTargets[target(lot)]);

describe("counting by place and wine", () => {
  it("shows one input for two deliveries of a package, and tells two vintages apart by name", async () => {
    const container = await open();
    expect([...container.querySelectorAll<HTMLInputElement>("input[data-count-key]")].map(item => item.dataset.countKey)).toEqual([OTHER, GROUP, ZERO]);
    expect(input(container, GROUP).value).toBe("9");
    expect(input(container, GROUP).getAttribute("aria-label")).toMatch(/^Sealed bottles counted for Producer Wine · 2021 · 750 ml at Rack, ref …/);
    expect(input(container, OTHER).getAttribute("aria-label")).toMatch(/^Sealed bottles counted for Producer Wine · 2019 · 750 ml at Rack, ref …/);
    expect(container.textContent).toContain("Counted together from 2 deliveries. If your number differs, Terroir spreads the difference across them: missing bottles come off the oldest delivery first, and extra ones go on the newest.");
    expect(container.textContent).toContain("0 of 3 checked · 3 to go");
    // The delivery with the higher id can still be found by its id.
    await type(container.querySelector<HTMLInputElement>('input[type="search"]')!, id(202));
    expect([...container.querySelectorAll<HTMLInputElement>("input[data-count-key]")].map(item => item.dataset.countKey)).toEqual([GROUP]);
  });
  it("saves a shortage on the oldest delivery and an overage on the newest", async () => {
    const container = await open();
    await type(input(container, GROUP), "7"); expect(targets()).toEqual(["3", "4", "4", "0"]);
    await type(input(container, GROUP), "12"); expect(targets()).toEqual(["6", "6", "4", "0"]);
    expect(container.textContent).toContain("Expected 9 sealed bottles · 3 bottles more than expected");
    await type(input(container, GROUP), "2000"); expect(targets()).toEqual(["1000", "1000", "4", "0"]);
    await type(input(container, GROUP), "9"); expect(targets()).toEqual(["3", "6", "4", "0"]);
  });
  it("does not claim an order when a delivery has no date", async () => {
    current = { ...stock, lots: stock.lots.map(({ receivedAt: _receivedAt, ...lot }) => lot) };
    const container = await open();
    expect(container.textContent).toContain("Terroir spreads the difference across them."); expect(container.textContent).not.toContain("oldest");
  });
  it.each(["", "x", "2001"])("keeps %j on every delivery, so the line stays blocked after a reload", async text => {
    const first = await open(); await type(input(first, GROUP), text);
    expect(targets().slice(0, 2)).toEqual([text, text]);
    await act(async () => roots.splice(0)[0].unmount());
    const container = await mount();
    expect(input(container, GROUP).value).toBe(text); expect(input(container, GROUP).getAttribute("aria-invalid")).toBe("true");
    expect(tick(container, GROUP).disabled).toBe(true); expect(button(container, "Record count").disabled).toBe(true);
  });
  it("asks again when saved numbers are out of range for one delivery but would fit the group", async () => {
    const form = freshCountForm(user, session);
    saveCountForm(localStorage, { ...form, sealedTargets: { ...form.sealedTargets, [target(id(201))]: "1500", [target(id(202))]: "1500" } });
    const container = await mount();
    expect(input(container, GROUP).value).toBe(""); expect(tick(container, GROUP).disabled).toBe(true);
  });
  it("ticks and unticks every delivery of the line at once, and retyping the same number needs a new tick", async () => {
    const container = await open(); const reviews = () => readCountReviews(localStorage, saved());
    await click(tick(container, GROUP)); expect(reviews()).toEqual({ [key(id(201))]: "3", [key(id(202))]: "6" });
    expect(container.textContent).toContain("1 of 3 checked");
    await click(tick(container, GROUP)); expect(reviews()).toEqual({});
    await click(tick(container, GROUP)); await type(input(container, GROUP), "7"); expect(reviews()).toEqual({});
    await type(input(container, GROUP), "9"); expect(reviews()).toEqual({}); expect(tick(container, GROUP).checked).toBe(false);
  });
  it("folds a wine with nothing expected, keeps it in the count, and opens it for the next line to check", async () => {
    const container = await open(); const fold = input(container, ZERO).closest("details")!;
    expect(fold.open).toBe(false); expect(fold.querySelector("summary")!.textContent).toBe("Nothing expected here (1)");
    await click(tick(container, GROUP)); await click(tick(container, OTHER));
    expect(button(container, "Record count").disabled).toBe(true);
    await click(button(container, "Next to check"));
    expect(fold.open).toBe(true); expect(document.activeElement).toBe(input(container, ZERO));
    expect(container.textContent).toContain("1 still to check");
    await click(tick(container, ZERO)); expect(container.textContent).toContain("All checked");
    expect(readCountReviews(localStorage, saved())[ZERO]).toBe("0"); expect(button(container, "Record count").disabled).toBe(false);
    await type(input(container, ZERO), "1");
    expect(targets()[3]).toBe("1"); expect(tick(container, ZERO).checked).toBe(false);
    // The fold neither closes nor rebuilds the line while its number changes, and a found bottle is in sight after a reload.
    const field = input(container, ZERO); await type(field, "0"); expect(input(container, ZERO)).toBe(field); expect(field.closest("details")!.open).toBe(true);
    await type(field, "1"); await act(async () => roots.splice(0)[0].unmount());
    const again = await mount(); expect(input(again, ZERO).closest("details")!.open).toBe(true); expect(again.textContent).toContain("1 still to check · bottles found on 1");
  });
  it("gives every zero-expected wine its own tick inside the closed fold, also at two places with one name", async () => {
    const OTHER_RACK = id(32), second = id(205), zeroStock = stock.lots[3];
    current = { ...stock, bottles: [...stock.bottles, { ...stock.bottles[3], bottle: { ...stock.bottles[3].bottle, bottleId: id(305), lotId: second }, custodyLocationId: OTHER_RACK }],
      lots: [...stock.lots, { ...zeroStock, lotId: second, custodyLocationId: OTHER_RACK }] };
    const pair = { lotId: second, custodyLocationId: OTHER_RACK };
    saveCountForm(localStorage, freshCountForm(user, { ...session, lots: [...session.lots, { ...pair, packageCount: 0, postingVersion: 2 }],
      display: { bottles: [], lots: [...session.display!.lots, { ...pair, locationLabel: "Rack", wineName: "Wine" }] } }));
    const container = await mount(), there = `lot:${second}:${OTHER_RACK}`, fold = input(container, ZERO).closest("details")!;
    expect(fold.open).toBe(false);
    const outsideTicks = [...container.querySelectorAll<HTMLInputElement>('form input[type="checkbox"]')].filter(box => !box.closest("details"));
    expect(outsideTicks.map(box => box.dataset.countReviewKey)).toEqual([OTHER, GROUP]);
    for (const box of outsideTicks) await click(box);
    expect(container.textContent).toContain("2 still to check"); expect(button(container, "Record count").disabled).toBe(true);
    await click(tick(container, ZERO));
    expect(tick(container, there).checked).toBe(false); expect(button(container, "Record count").disabled).toBe(true);
    await click(tick(container, there)); expect(button(container, "Record count").disabled).toBe(false);
  });
  it("moves through the lines in the order they are drawn, zero-expected ones last", async () => {
    // By name alone the zero-expected wine would come first.
    const first = { ...NONE, producerName: "Alpha" };
    current = { ...stock, bottles: stock.bottles.map((row, i) => i === 3 ? { ...row, identity: first } : row), lots: stock.lots.map((lot, i) => i === 3 ? { ...lot, identity: first } : lot) };
    const container = await open(), drawn = [...container.querySelectorAll<HTMLInputElement>("input[data-count-key]")].map(item => item.dataset.countKey), visited = [];
    expect(drawn).toEqual([OTHER, GROUP, ZERO]);
    for (let i = 0; i < drawn.length; i++) { await click(button(container, "Next to check")); visited.push((document.activeElement as HTMLInputElement).dataset.countKey); }
    expect(visited).toEqual(drawn);
  });
  it.each([
    ["offsetting numbers", ["4", "5"], "9", "5 (expected 6), 4 (expected 3)", "Same total, but split differently"],
    ["a shortage on the newest delivery", ["1", "6"], "7", "6 (expected 6), 1 (expected 3)", "2 bottles fewer than expected"],
  ])("shows %s saved per delivery, counts the line as different, and spreads it only when asked", async (_name, numbers, total, words, compared) => {
    const form = freshCountForm(user, session);
    saveCountForm(localStorage, { ...form, sealedTargets: { ...form.sealedTargets, [target(id(201))]: numbers[0], [target(id(202))]: numbers[1] } });
    const before = localStorage.getItem(countFormKey(user, scope)), container = await mount(), note = () => container.querySelector("[data-count-saved-apart]");
    expect(input(container, GROUP).value).toBe(total); expect(container.textContent).toContain(`Expected 9 sealed bottles · ${compared}`);
    expect(note()!.textContent).toContain(`Saved earlier, one number per delivery, oldest first: ${words}. Recording uses these numbers`);
    expect(container.textContent).not.toContain("missing bottles come off the oldest"); expect(container.textContent).toContain("1 different from expected");
    expect(container.querySelector('[aria-label="Differences from expected"]')!.textContent).toContain("the numbers saved for its deliveries differ");
    expect(localStorage.getItem(countFormKey(user, scope))).toBe(before);
    await click(tick(container, GROUP)); await click(button(container, `Use ${total} as one number`));
    expect(note()).toBeNull(); expect(tick(container, GROUP).checked).toBe(false);
    expect(targets().slice(0, 2)).toEqual(total === "9" ? ["3", "6"] : ["3", "4"]);
  });
  it("names the numbers already saved when one delivery has none", async () => {
    const form = freshCountForm(user, session);
    saveCountForm(localStorage, { ...form, sealedTargets: { ...form.sealedTargets, [target(id(201))]: "3", [target(id(202))]: "" } });
    const container = await mount();
    expect(input(container, GROUP).value).toBe(""); expect(tick(container, GROUP).disabled).toBe(true);
    expect(container.querySelector("[data-count-saved-apart]")!.textContent).toBe("Saved earlier, one number per delivery, oldest first: no number (expected 6), 3 (expected 3). Enter one number for all of them.");
  });
  it("says how many bottles of the wine here are outside this count, one not set up yet included", async () => {
    const extra = (lot: string, packageCount: number, identity: typeof V2021, place = PLACE_ID) => ({ ...stock.lots[0], lotId: lot, packageCount, identity, custodyLocationId: place });
    // Lots without bottle rows are not set up, so no plan includes them. The last two are another place and an empty lot.
    current = { ...stock, lots: [...stock.lots, extra(id(206), 5, V2021), extra(id(207), 1, V2021), extra(id(208), 2, NONE), extra(id(209), 7, V2019, id(33)), extra(id(210), 0, V2019)] };
    const container = await open(), note = (line: string) => input(container, line).closest("section")!.querySelector("[data-count-outside]")?.textContent;
    expect(note(GROUP)).toBe("Terroir also has 6 sealed bottles of this wine here from 2 other deliveries not in this count. If you count the whole shelf, take 6 off before you enter the number.");
    expect(note(OTHER)).toBeUndefined();
    // Bottles of this wine can stand on the shelf, so it is not filed under "Nothing expected here".
    expect(note(ZERO)).toContain("2 sealed bottles"); expect(input(container, ZERO).closest("details")).toBeNull();
  });
  it("compares only a number the line accepts, and drops a producer only when the name starts with that whole word", async () => {
    const container = await open(); await type(input(container, GROUP), "2001");
    expect(container.textContent).toContain("Expected 9 sealed bottles · enter a whole number to compare");
    expect(identityText({ ...V2021, producerName: "Val", wineName: "Valpolicella" })).toBe("Val Valpolicella · 2021 · 750 ml");
    expect(identityText({ ...V2021, producerName: "Val", wineName: "Val Rosso" })).toBe("Val Rosso · 2021 · 750 ml");
  });
  it("sends the current per-lot command, the untouched zero included", async () => {
    const container = await open(); await type(input(container, GROUP), "8");
    for (const line of [GROUP, OTHER, ZERO]) await click(tick(container, line));
    await click(button(container, "Record count"));
    expect(sent).toHaveLength(1);
    const command = countSessionCommandSchema.parse(JSON.parse(sent[0]).command);
    expect(command.sealedEntries.map(entry => [entry.lotId, entry.expectedPackages, entry.targetPackages])).toEqual([[id(201), 3, 3], [id(202), 6, 5], [id(203), 4, 4], [id(204), 0, 0]]);
  });
  it("opens a count, its ticks and a plan saved before grouping without changing a byte", async () => {
    // Per-lot numbers this screen would spread differently, with one delivery ticked.
    const form = freshCountForm(user, session), edited = { ...form, sealedTargets: { ...form.sealedTargets, [target(id(201))]: "1" } };
    saveCountForm(localStorage, edited); retainCountReview(localStorage, saved(), key(id(201)), true);
    const plan = createCountPlan(stock, randomUUID, "2026-12-11T06:00:00Z");
    saveCountPlan(localStorage, { ...plan, targets: [...plan.targets].sort((a, b) => a.key.localeCompare(b.key)) }, null);
    const keys = [countFormKey(user, scope), countReviewKey(edited), countPlanKey(user, scope)], before = keys.map(item => localStorage.getItem(item));
    const container = await mount();
    expect(input(container, GROUP).value).toBe("7"); expect(tick(container, GROUP).checked).toBe(false);
    expect(tick(container, GROUP).disabled).toBe(false); expect(container.textContent).not.toContain("couldn’t be read back");
    expect(before.every(Boolean)).toBe(true); expect(keys.map(item => localStorage.getItem(item))).toEqual(before);
  });
  it("falls back to the captured name, one line per lot, when stock no longer has the lots", async () => {
    current = { ...stock, bottles: [], lots: [] };
    const container = await open(); const lines = [...container.querySelectorAll<HTMLInputElement>("input[data-count-key]")];
    expect(lines).toHaveLength(4); expect(lines.map(line => line.value).sort()).toEqual(["0", "3", "4", "6"]);
    for (const line of lines) expect(line.getAttribute("aria-label")).toContain("Sealed bottles counted for Wine at Rack, ref …");
    expect(new Set(lines.map(line => line.getAttribute("aria-label"))).size).toBe(4);
  });
  it("lists the plan by wine and place, with one line for both deliveries", async () => {
    const container = await mount(); const list = [...container.querySelectorAll("article")].map(item => item.textContent);
    expect(list).toHaveLength(3); expect(button(container, "Start counting (3 lines)")).toBeTruthy();
    expect(list[2]).toContain("Rack · WineProducer · 2021 · 750 ml9 sealed bottles expected · In this part"); expect(list[2]).toContain("2 deliveries, counted together.");
  });
});
