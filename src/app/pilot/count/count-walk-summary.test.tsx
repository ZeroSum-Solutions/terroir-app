import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { freshCountForm, saveCountForm } from "@/domains/custody/count-form";
import type { CountSession } from "@/domains/custody/count-session";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { countReviewKey } from "./count-progress";
import { CountClient } from "./count-client";
import { CountEndSummary } from "./count-walk-summary";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const roots: Root[] = [];
const actorUserId = id(90);
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine",
  vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const workspace: StockWorkspace = { actorUserId, scope, context: { businessName: "Business A", venueName: "Venue A" },
  bottles: [{ bottle, custodyLocationId: id(15), locationLabel: "Shelf 2", identity }], lots: [] };
// Synthetic cutoff: input order is deliberately not walk order. "Shelf 2" must precede "Shelf 10".
const session: CountSession = { version: 1, kind: "count_session", sessionId: id(50), operationKey: id(51), scope, cutoff: "2026-10-11T23:00:00Z",
  bottles: [{ ...bottle, bottleId: id(101), remainingMl: 300 }, { ...bottle, bottleId: id(102), remainingMl: 400 }],
  lots: [{ lotId: id(202), custodyLocationId: id(212), packageCount: 3, postingVersion: 1 }, { lotId: id(201), custodyLocationId: id(211), packageCount: 6, postingVersion: 2 }],
  display: {
    bottles: [{ bottleId: id(101), locationLabel: "Shelf 10", wineName: "Zinfandel" }, { bottleId: id(102), locationLabel: "Shelf 2", wineName: "Albarino" }],
    lots: [{ lotId: id(202), custodyLocationId: id(212), locationLabel: "Shelf 10", wineName: "Chablis" }, { lotId: id(201), custodyLocationId: id(211), locationLabel: "Shelf 2", wineName: "Barolo" }],
  } };
const WALK = [`bottle:${id(102)}`, `lot:${id(201)}:${id(211)}`, `bottle:${id(101)}`, `lot:${id(202)}:${id(212)}`];
const form = freshCountForm(actorUserId, session);
let transport: ReturnType<typeof vi.fn>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, input: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(input)).digest()).buffer } });
  localStorage.clear(); vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  transport = vi.fn(async () => Response.json(workspace)); vi.stubGlobal("fetch", transport);
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals(); });

async function render(node: ReactNode) { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(node)); return container; }
async function mount() { saveCountForm(localStorage, form); return render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />); }
function button(container: ParentNode, text: string | RegExp) {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => typeof text === "string" ? item.textContent?.trim() === text : text.test(item.textContent ?? ""));
  if (!found) throw new Error(`Missing button ${text}`); return found;
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function type(element: HTMLInputElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); }); }
async function choose(select: HTMLSelectElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value); select.dispatchEvent(new Event("change", { bubbles: true })); }); }
const input = (container: ParentNode, key: string) => container.querySelector<HTMLInputElement>(`input[data-count-key="${key}"]`)!;
const review = (container: ParentNode, key: string) => container.querySelector<HTMLInputElement>(`input[data-count-review-key="${key}"]`)!;
const keys = (container: ParentNode) => [...container.querySelectorAll<HTMLInputElement>("input[data-count-key]")].map(item => item.dataset.countKey);
const selects = (container: ParentNode) => [...container.querySelectorAll<HTMLSelectElement>("select")];
const posts = () => transport.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");

describe("count walk", () => {
  it("renders observations in place order with a heading and whole-place progress per place", async () => {
    const container = await mount();
    expect(keys(container)).toEqual(WALK);
    const headings = [...container.querySelectorAll("form h4")].map(heading => heading.textContent);
    expect(headings).toEqual(["Shelf 2", "Shelf 10", "Whole cutoff summary"]);
    expect(container.textContent).toContain("0 of 2 reviewed in Shelf 2");
    await click(review(container, WALK[0]));
    expect(container.textContent).toContain("1 of 2 reviewed in Shelf 2");
    expect(container.textContent).toContain("0 of 2 reviewed in Shelf 10");
  });

  it("toggles the uncounted-only view with a live remaining count and keeps the existing select in step", async () => {
    const container = await mount();
    const toggle = button(container, /^Uncounted only/);
    expect(toggle.type).toBe("button"); expect(toggle.className).toContain("min-h-11");
    expect(toggle.textContent).toBe("Uncounted only (4)"); expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await click(review(container, WALK[0]));
    await click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true"); expect(toggle.textContent).toBe("Uncounted only (3)");
    expect(selects(container)[1].value).toBe("remaining");
    expect(keys(container)).toEqual(WALK.slice(1));
    expect(container.textContent).toContain("Showing 3 of 4");
    await click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false"); expect(selects(container)[1].value).toBe("all");
    expect(keys(container)).toEqual(WALK);
  });

  it("jumps to the next unreviewed line in walk order and wraps", async () => {
    const container = await mount();
    const next = button(container, "Next unreviewed");
    expect(next.type).toBe("button"); expect(next.className).toContain("min-h-11");
    await click(next); expect(document.activeElement).toBe(input(container, WALK[0]));
    await click(next); expect(document.activeElement).toBe(input(container, WALK[1]));
    await click(review(container, WALK[2]));
    await click(next); expect(document.activeElement).toBe(input(container, WALK[3]));
    await click(next); expect(document.activeElement).toBe(input(container, WALK[0]));
    for (const key of WALK) if (!review(container, key).checked) await click(review(container, key));
    expect(next.disabled).toBe(true);
    expect(container.textContent).toContain("Every observation is reviewed.");
  });

  it("names the filter hiding the next unreviewed line and clears filters only when chosen", async () => {
    const container = await mount();
    await choose(selects(container)[0], "Shelf 2");
    await click(review(container, WALK[0])); await click(review(container, WALK[1]));
    await click(button(container, "Next unreviewed"));
    const notice = [...container.querySelectorAll('[role="status"]')].find(item => item.textContent?.includes("next unreviewed line"))!;
    expect(notice.textContent).toContain("Zinfandel at Shelf 10"); expect(notice.textContent).toContain("place Shelf 2");
    expect(selects(container)[0].value).toBe("Shelf 2");
    expect(container.querySelector(`input[data-count-key="${WALK[2]}"]`)).toBeNull();
    await click(button(container, "Clear filters and go to it"));
    expect(selects(container)[0].value).toBe(""); expect(selects(container)[1].value).toBe("all");
    expect(document.activeElement).toBe(input(container, WALK[2]));
    expect(container.textContent).not.toContain("next unreviewed line");
  });

  it("summarises the whole cutoff with discrepancy and invalid breakdowns even when filters hide lines", async () => {
    const container = await mount();
    await type(input(container, WALK[1]), "4");
    await type(input(container, WALK[0]), "450");
    await type(input(container, WALK[2]), "abc");
    await type(container.querySelector<HTMLInputElement>('input[type="search"]')!, "Barolo");
    expect(keys(container)).toEqual([WALK[1]]);
    const summary = container.querySelector('[role="region"][aria-labelledby]')!;
    expect(summary.textContent).toContain("Whole cutoff summary");
    expect(summary.textContent).toContain("including lines hidden by filters");
    const stats = Object.fromEntries([...summary.querySelectorAll("dt")].map(dt => [dt.textContent, dt.nextElementSibling?.textContent]));
    expect(stats).toEqual({ Reviewed: "0", Uncounted: "4", Discrepancies: "2", Invalid: "1" });
    const variances = [...summary.querySelectorAll('[aria-label="Count discrepancies"] li')].map(li => li.textContent);
    expect(variances).toEqual([
      "Albarino · Shelf 2: expected 400 ml → observed 450 ml (+50 ml)",
      "Barolo · Shelf 2: expected 6 packages → observed 4 packages (−2 packages)",
    ]);
    const invalid = summary.querySelector('[aria-label="Invalid count observations"]')!;
    expect(invalid.closest(".text-risk-ink")).not.toBeNull();
    expect(invalid.textContent).toContain("Zinfandel · Shelf 10");
    expect(summary.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(summary.textContent).not.toMatch(/stock (has )?changed/i);
  });

  it("never reviews, records or changes the record button through walk controls", async () => {
    const container = await mount();
    const reviewKey = countReviewKey(form); const before = localStorage.getItem(reviewKey);
    await choose(selects(container)[0], "Shelf 10");
    await click(button(container, /^Uncounted only/)); await click(button(container, "Next unreviewed")); await click(button(container, "Next unreviewed"));
    await choose(selects(container)[0], "Shelf 2"); await click(button(container, "Uncounted only (4)"));
    expect(localStorage.getItem(reviewKey)).toBe(before);
    expect([...container.querySelectorAll<HTMLInputElement>("input[data-count-review-key]")].some(item => item.checked)).toBe(false);
    await click(button(container, "Review count correction"));
    expect(button(container, "Retain and record whole count").disabled).toBe(true);
    expect(posts()).toHaveLength(0);
    await choose(selects(container)[0], "");
    for (const key of WALK) await click(review(container, key));
    expect(button(container, "Retain and record whole count").disabled).toBe(false);
    expect(posts()).toHaveLength(0);
  });

  it("renders an empty-safe summary without a ready claim and adapts wording to pending, recorded, and colliding rows", async () => {
    const empty = await render(<CountEndSummary lines={[]} />);
    expect(empty.textContent).toContain("0 of 0 reviewed");
    expect(empty.querySelector("details")).toBeNull();

    const colliding = [
      { key: "bottle:a", id: "a", kind: "bottle" as const, locationId: "", location: "Shelf 2", wine: "Albarino", value: "300", expected: 400, max: 750, valid: true, reviewed: true, difference: -100 },
      { key: "bottle:b", id: "b", kind: "bottle" as const, locationId: "", location: "Shelf 2", wine: "Albarino", value: "350", expected: 400, max: 750, valid: true, reviewed: true, difference: -50 },
    ];
    const tails = new Map([["bottle:a", "…00000001"], ["bottle:b", "…00000002"]]);

    const pending = await render(<CountEndSummary lines={colliding} tails={tails} status="pending" />);
    expect(pending.textContent).toContain("awaiting confirmation");
    expect(pending.textContent).not.toContain("record when ready");
    expect(pending.textContent).not.toContain("does not change stock");
    expect(pending.textContent).toContain("Albarino · Shelf 2 · ID …00000001");
    expect(pending.textContent).toContain("Albarino · Shelf 2 · ID …00000002");

    const recorded = await render(<CountEndSummary lines={colliding} tails={tails} status="recorded" />);
    expect(recorded.textContent).toContain("Count recorded with a matching receipt.");
    expect(recorded.textContent).not.toContain("record when ready");
    expect(recorded.textContent).not.toContain("before recording");

    const rejected = await render(<CountEndSummary lines={colliding} tails={tails} status="rejected" />);
    expect(rejected.textContent).toContain("attempt was rejected");
    expect(rejected.textContent).not.toContain("awaiting confirmation");
    expect(rejected.textContent).not.toContain("record when ready");

    const blocked = await render(<CountEndSummary lines={colliding} tails={tails} status="blocked" />);
    expect(blocked.textContent).toContain("Recording is currently blocked");
    expect(blocked.textContent).not.toContain("record when ready");
    expect(blocked.textContent).not.toContain("does not change stock");
  });

  it("clears a stale hidden-line notice permanently on filter-only changes without resurrecting it", async () => {
    const container = await mount();
    await choose(selects(container)[0], "Shelf 10");
    await click(button(container, "Next unreviewed"));
    expect(container.textContent).toContain("Albarino at Shelf 2");
    await choose(selects(container)[0], "");
    expect(container.textContent).not.toContain("next unreviewed line");
    await choose(selects(container)[0], "Shelf 10");
    expect(container.textContent).not.toContain("next unreviewed line");
  });
});
