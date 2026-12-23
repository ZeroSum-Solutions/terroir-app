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
let sent: string[] = [], current = stock, answer: () => Response;
/** What the read of reversed and counted-to-zero deliveries answers. */
let deliveries: () => Response | Promise<Response>;
const known = (reversed: string[], countedToZero: string[] = []) => () => Response.json({ actorUserId: user, scope, reversed, countedToZero });

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, input: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(input)).digest()).buffer } });
  localStorage.clear(); sent = []; current = stock; deliveries = known([]); answer = () => { throw new Error("no answer"); };
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/pilot/count/deliveries")) return deliveries();
    if (init?.method !== "POST") return Response.json(current);
    sent.push(String(init.body)); return answer();
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals(); });

async function mount() {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />)); return container;
}
async function open(counted = session) { saveCountForm(localStorage, freshCountForm(user, counted)); return mount(); }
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
    expect(fold.open).toBe(false); expect(input(container, there).closest("details")).not.toBe(fold);
    // Two places with one name are two places, each with its own heading, card and filter.
    const headings = [...container.querySelectorAll("form h4")].map(item => item.textContent).filter(text => text !== "Count summary");
    expect(headings).toEqual(["Rack (place ref 00001f)", "Rack (place ref 000020)"]);
    expect(tick(container, there).getAttribute("aria-label")).toContain("at Rack (place ref 000020)"); expect([...container.querySelectorAll("option")].map(item => item.textContent)).toEqual(expect.arrayContaining(headings));
    const outsideTicks = [...container.querySelectorAll<HTMLInputElement>('form input[type="checkbox"]')].filter(box => !box.closest("details"));
    expect(outsideTicks.map(box => box.dataset.countReviewKey)).toEqual([OTHER, GROUP]);
    for (const box of outsideTicks) await click(box);
    expect(container.textContent).toContain("2 lines still to check"); expect(button(container, "Record count").disabled).toBe(true);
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
    expect(note(GROUP)).toBe("Terroir also has 6 sealed bottles of this wine here from 2 other deliveries not in this count. If you count the whole shelf, take 6 off before you enter the number. If it holds fewer than 6, enter 0: the other deliveries are then short too, and this count can’t record that.");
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
  it("finds a line by the name on any of its deliveries", async () => {
    current = { ...stock, lots: stock.lots.map(lot => lot.lotId === id(202) ? { ...lot, identity: { ...V2021, producerName: "Newname" } } : lot) };
    const container = await open(); await type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "newname");
    expect([...container.querySelectorAll<HTMLInputElement>("input[data-count-key]")].map(item => item.dataset.countKey)).toEqual([GROUP]);
  });
  it("opens the fold again for a later search after a found bottle and a closed fold", async () => {
    const container = await open(), fold = input(container, ZERO).closest("details")!;
    await type(input(container, ZERO), "1"); expect(fold.open).toBe(true);
    await act(async () => { fold.open = false; fold.dispatchEvent(new Event("toggle")); }); expect(fold.open).toBe(false);
    await type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "2015");
    expect(input(container, ZERO).closest("details")!.open).toBe(true);
  });
  it("tells two places with one name apart in the plan", async () => {
    const elsewhere = { ...stock.lots[2], lotId: id(202), custodyLocationId: id(32) };
    current = { ...stock, lots: [...stock.lots, elsewhere] };
    const container = await mount(), list = [...container.querySelectorAll("article")].map(item => item.textContent);
    expect(list.filter(text => text!.includes("At Rack (place ref 000020)"))).toHaveLength(1); expect(list.filter(text => text!.includes("At Rack (place ref 00001f)"))).toHaveLength(3);
  });
  it("lists the plan by wine and place, with one line for both deliveries", async () => {
    const container = await mount(); const list = [...container.querySelectorAll("article")].map(item => item.textContent);
    expect(list).toHaveLength(3); expect(button(container, "Start counting (3 lines)")).toBeTruthy();
    expect(list[2]).toContain("Rack · WineProducer · 2021 · 750 ml9 sealed bottles expected · In this part"); expect(list[2]).toContain("2 deliveries, counted together.");
  });
});

describe("bottles outside the count that change while it is open", () => {
  const withOutside = (packageCount: number): StockWorkspace => ({ ...stock, lots: [...stock.lots, { ...stock.lots[0], lotId: id(206), packageCount }] });
  const note = (container: ParentNode, name: "outside" | "outside-changed") => input(container, GROUP).closest("section")!.querySelector(`[data-count-${name}]`)?.textContent;
  const tickAll = async (container: ParentNode) => { for (const line of [GROUP, OTHER, ZERO]) if (!tick(container, line).checked) await click(tick(container, line)); };
  const reads = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method !== "POST").length;
  const reload = async () => { await act(async () => roots.splice(0)[0].unmount()); return mount(); };

  it("sends nothing, clears only that line's tick and names both amounts; a new tick records", async () => {
    current = withOutside(6); const container = await open();
    await type(input(container, GROUP), "8"); await tickAll(container);
    current = withOutside(5); await click(button(container, "Record count"));
    expect(sent).toEqual([]); expect([GROUP, OTHER, ZERO].map(line => tick(container, line).checked)).toEqual([false, true, true]);
    expect(container.textContent).toContain("Nothing was recorded. Bottles outside this count changed for Producer Wine · 2021 · 750 ml at Rack, so its tick is cleared.");
    expect(note(container, "outside")).toContain("take 5 off"); expect(note(container, "outside-changed")).toBe("Stock changed since you entered this number: the other deliveries here held 6 sealed bottles then and hold 5 now. Check the number, then tick this line again.");
    expect(button(container, "Record count").disabled).toBe(true); expect(targets().slice(0, 2)).toEqual(["3", "5"]);
    await type(input(container, GROUP), "9"); expect(note(container, "outside-changed")).toBeUndefined();
    await tickAll(container); await click(button(container, "Record count")); expect(sent).toHaveLength(1);
  });
  it("also catches a delivery put away here after the line was ticked", async () => {
    const container = await open(); await tickAll(container);
    current = withOutside(2); await click(button(container, "Record count"));
    expect(sent).toEqual([]); expect(tick(container, GROUP).checked).toBe(false); expect(note(container, "outside-changed")).toContain("held 0 sealed bottles then and hold 2 now");
  });
  it("remembers the amount a tick rests on over a reload of the page", async () => {
    current = withOutside(6); await tickAll(await open());
    current = withOutside(5); const container = await reload();
    expect(tick(container, GROUP).checked).toBe(false); expect(tick(container, OTHER).checked).toBe(true); expect(note(container, "outside-changed")).toContain("held 6 sealed bottles");
    await click(tick(container, GROUP)); expect(note(container, "outside-changed")).toBeUndefined();
    expect(tick(await reload(), GROUP).checked).toBe(true);
  });
  it("records at once when nothing outside changed, after one more read of stock", async () => {
    current = withOutside(6); const container = await open(); await tickAll(container);
    const before = reads(); await click(button(container, "Record count"));
    expect(reads()).toBe(before + 1); expect(sent).toHaveLength(1);
  });
  it("sends nothing when stock can't be read just before recording, and keeps the ticks", async () => {
    const container = await open(); await tickAll(container); const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementationOnce(async () => new Response("{}", { status: 503 }));
    await click(button(container, "Record count"));
    expect(sent).toEqual([]); expect(container.textContent).toContain("Stock couldn’t be checked just before recording, so nothing was sent."); expect(tick(container, GROUP).checked).toBe(true);
    vi.mocked(fetch).mockImplementation(answer); await click(button(container, "Record count")); expect(sent).toHaveLength(1);
  });
  it("locks the count while stock is checked, and one press sends one request", async () => {
    const container = await open(); await tickAll(container); let release = () => {};
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(Response.json(current)); }));
    const record = button(container, "Record count"); await act(async () => { record.click(); record.click(); });
    expect(input(container, GROUP).disabled).toBe(true); expect(tick(container, GROUP).disabled).toBe(true); expect(sent).toEqual([]);
    await act(async () => release()); await vi.waitFor(() => expect(sent).toHaveLength(1));
  });
  it("sends nothing when the saved count changes in another tab during the check", async () => {
    const container = await open(); await tickAll(container); let release = () => {};
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(Response.json(current)); }));
    await click(button(container, "Record count"));
    localStorage.setItem(countFormKey(user, scope), JSON.stringify({ ...saved(), sealedTargets: { ...saved().sealedTargets, [target(id(203))]: "1" } }));
    await act(async () => release());
    expect(sent).toEqual([]); expect(container.textContent).toContain("Something changed while stock was being checked, so nothing was sent.");
  });
  it("says when stock was read next to the amount to take off", async () => {
    current = { ...withOutside(6), observation: { startedAt: "2026-12-11T10:00:00Z", completedAt: "2026-12-11T10:00:01Z", consistency: "multiquery" } };
    expect(note(await open(), "outside")).toMatch(/^As of .*:00.*, Terroir also has 6 sealed bottles/);
  });
});

describe("deliveries that were taken back or counted to zero", () => {
  // The newer delivery of the 2021 wine was taken back; six of the older one stand.
  const emptied = (...lots: string[]): StockWorkspace => ({ ...stock, bottles: stock.bottles.filter(row => !lots.includes(row.bottle.lotId)),
    lots: stock.lots.map(lot => lots.includes(lot.lotId) ? { ...lot, packageCount: 0, materializedCount: 0 } : lot) });
  const countOf = (...lots: string[]): CountSession => ({ ...session, lots: session.lots.map(lot => lots.includes(lot.lotId) ? { ...lot, packageCount: 0 } : lot) });
  const tickAll = async (container: ParentNode) => { for (const line of [GROUP, OTHER, ZERO]) await click(tick(container, line)); };
  const card = (container: ParentNode) => input(container, GROUP).closest("section")!.textContent;
  const FAILED = "Terroir couldn’t check which deliveries were taken back or counted to zero";

  it("puts extra bottles on the delivery that stands, and sends that", async () => {
    current = emptied(id(201)); deliveries = known([id(201)]);
    const container = await open(countOf(id(201))); await type(input(container, GROUP), "8");
    expect(targets().slice(0, 2)).toEqual(["0", "8"]); expect(card(container)).toContain("extra ones go on the newest that wasn’t taken back or replaced");
    await tickAll(container); await click(button(container, "Record count"));
    expect(countSessionCommandSchema.parse(JSON.parse(sent[0]).command).sealedEntries.slice(0, 2).map(entry => [entry.expectedPackages, entry.targetPackages])).toEqual([[0, 0], [6, 8]]);
  });
  it("asks for the number again when an earlier screen saved the extra bottle on the reversed delivery", async () => {
    current = emptied(id(201)); deliveries = known([id(201)]); const counted = countOf(id(201)), form = freshCountForm(user, counted);
    saveCountForm(localStorage, { ...form, sealedTargets: { ...form.sealedTargets, [target(id(201))]: "2" } });
    const container = await mount(); expect(input(container, GROUP).value).toBe(""); expect(tick(container, GROUP).disabled).toBe(true);
    await type(input(container, GROUP), "8"); expect(targets().slice(0, 2)).toEqual(["0", "8"]); expect(tick(container, GROUP).disabled).toBe(false);
  });
  it("says that extra bottles must be received when no delivery there stands", async () => {
    deliveries = known([id(201), id(202)]); const container = await open();
    expect(card(container)).toContain("Extra bottles must be received"); expect(card(container)).toContain("receive only bottles that stock doesn’t show");
    await type(input(container, GROUP), "10"); expect(input(container, GROUP).value).toBe("10"); expect(card(container)).toContain("from 0 to 9"); expect(tick(container, GROUP).disabled).toBe(true);
    await type(input(container, GROUP), "7"); expect(targets().slice(0, 2)).toEqual(["3", "4"]); expect(tick(container, GROUP).disabled).toBe(false);
  });
  it.each([404, 503])("works as before when that read answers %i, and says so once", async (status) => {
    current = emptied(id(201)); deliveries = () => new Response("{}", { status });
    const plan = await mount(); expect(plan.textContent!.split(FAILED)).toHaveLength(2); expect(button(plan, "Start counting (3 lines)")).toBeTruthy();
    await act(async () => roots.splice(0)[0].unmount());
    const container = await open(countOf(id(201))); expect(container.textContent!.split(FAILED)).toHaveLength(2);
    await type(input(container, GROUP), "8"); expect(targets().slice(0, 2)).toEqual(["2", "6"]);
  });
  it("holds the plan, and never an open count, until the read has settled", async () => {
    current = emptied(id(201), id(203), id(204)); let release = () => {};
    deliveries = () => new Promise(resolve => { release = () => resolve(known([id(201)], [id(203)])()); });
    const plan = await mount(); expect(plan.textContent).toContain("Loading the count plan…");
    await act(async () => release());
    await vi.waitFor(() => expect(button(plan, "Start counting (2 lines)")).toBeTruthy());
    expect(plan.textContent).toContain("Deliveries that were taken back or replaced are left out."); expect(plan.textContent).not.toContain(FAILED);
    expect(plan.textContent).toContain("1 line can’t be counted here");
    await act(async () => roots.splice(0)[0].unmount());
    const container = await open(); expect(input(container, GROUP).disabled).toBe(false); await type(input(container, GROUP), "8"); expect(targets().slice(0, 2)).toEqual(["3", "5"]);
  });
  it("leaves a count that was sent as it was sent, so its answer can still be asked for", async () => {
    current = emptied(id(201)); deliveries = () => new Response("{}", { status: 503 });
    const first = await open(countOf(id(201))); await type(input(first, GROUP), "8"); await tickAll(first); await click(button(first, "Record count")); expect(sent).toHaveLength(1);
    await act(async () => roots.splice(0)[0].unmount()); deliveries = known([id(201)]);
    const container = await mount(); expect(input(container, GROUP).value).toBe("8"); expect(card(container)).not.toContain("Enter a whole number");
  });
  it("sends a refused count again as asked once the read shows which delivery was taken back", async () => {
    current = emptied(id(201)); deliveries = () => new Response("{}", { status: 503 });
    answer = () => Response.json({ code: "PHYSICAL_COUNT_DELIVERY_REVERSED", message: "x" }, { status: 409 });
    const container = await open(countOf(id(201))); await type(input(container, GROUP), "8"); await tickAll(container); await click(button(container, "Record count"));
    await vi.waitFor(() => expect(button(container, "Discard and reload stock")).toBeTruthy());
    deliveries = known([id(201)]); await click(button(container, "Discard and reload stock"));
    await vi.waitFor(() => expect(input(container, GROUP).value).toBe("")); expect(button(container, "Record count").disabled).toBe(true);
    await type(input(container, GROUP), "8"); await click(tick(container, GROUP)); await click(button(container, "Record count"));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(body => countSessionCommandSchema.parse(JSON.parse(body).command).sealedEntries.slice(0, 2).map(entry => entry.targetPackages))).toEqual([[2, 6], [0, 8]]);
  });
  it("reads a saved plan with a left-out delivery back, and can start it", async () => {
    current = emptied(id(201)); deliveries = known([id(201)]);
    const review = (container: ParentNode) => container.querySelector<HTMLInputElement>("input[data-count-slice-review]")!;
    const first = await mount(); await vi.waitFor(() => expect(review(first)).toBeTruthy()); await click(review(first));
    await act(async () => roots.splice(0)[0].unmount());
    const container = await mount(); await vi.waitFor(() => expect(review(container)?.checked).toBe(true));
    expect(container.textContent).toContain("Deliveries that were taken back or replaced are left out."); expect(button(container, "Start counting (3 lines)").disabled).toBe(false);
  });
});
