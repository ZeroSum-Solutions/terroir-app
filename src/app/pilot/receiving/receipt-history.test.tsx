import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { id } from "@/domains/custody/fixtures.test-helper";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import type { ReceiptHistoryPage } from "@/domains/pilot/receiving/history-page";
import { ReceiptHistory } from "./receipt-history";

vi.mock("motion/react", () => { const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
  const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, onLayoutAnimationComplete: _done, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
  return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });

const scope = { actorUserId: id(90), businessId: id(1), businessName: "Business", venueId: id(2), venueName: "Venue", role: "staff" };
const partition = { actorUserId: id(90), businessId: id(1), venueId: id(2) };
const row = (receipt: number, patch: Partial<ReceiptHistoryRow> = {}): ReceiptHistoryRow => ({ receiptId: id(receipt), businessId: id(1), venueId: id(2), packageId: id(30), sourceRef: `INV-${receipt}`,
  receivedAt: `2026-10-${String(receipt % 28 + 1).padStart(2, "0")}T12:00:00+00:00`, correctsReceiptId: null, packageCount: 6, packageVolumeMl: 750, producerName: "Producer", wineName: `Wine ${receipt}`, vintageKind: "year", vintageYear: 2021,
  reversed: false, reversedAt: null, correctionEventId: null, ...patch });
const wine = { approvalId: id(801), packageId: id(31), producerName: "Right", wineName: "Bottle", vintageKind: "year", vintageYear: 2020, packageKind: "bottle", volumeMl: 750, countryCode: "FR", canonicalIdentity: "right bottle 2020 750 ml" };
const page = (rows: ReceiptHistoryRow[], patch: Partial<ReceiptHistoryPage> = {}): ReceiptHistoryPage => ({ scope: partition, permissions: { canReceive: true, canCorrect: true, canReplace: true }, rows, replacements: [], nextCursor: null, ...patch });
const euros = (receipt: number) => ({ receiptId: id(receipt), cost: { costMinor: "1250", currency: "EUR" as const, basis: "per_package" as const } });

type Reply = Response | Promise<Response>;
let history: (params: URLSearchParams) => Reply; let correction: (body: string) => Reply; let asked: URLSearchParams[]; let sent: string[];
const roots: Root[] = [];
beforeEach(() => {
  localStorage.clear(); asked = []; sent = []; history = () => Response.json(page([row(5)])); correction = () => Response.json({}, { status: 503 });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (address: string, init: RequestInit) => {
    const url = new URL(address, "http://localhost");
    if (url.pathname.endsWith("/history")) { asked.push(url.searchParams); return history(url.searchParams); }
    if (url.pathname.endsWith("/lookup")) return Response.json({ scope, result: { kind: "ambiguous", confirmable: false, reason: "no_exact_identity", candidates: [wine] } });
    if (url.pathname.endsWith("/export")) return new Response("receipt_id\r\n", { headers: { "Content-Type": "text/csv; charset=utf-8" } });
    sent.push(String(init.body)); return correction(String(init.body));
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const named = (box: HTMLElement, label: string) => [...box.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === label);
async function click(box: HTMLElement, label: string) { const button = named(box, label); if (!button) throw new Error(`Missing ${label}`); await act(async () => button.click()); await settle(); }
async function fill(box: HTMLElement, label: string, value: string) {
  const field = [...box.querySelectorAll("label")].find((element) => element.textContent?.startsWith(label))!.querySelector<HTMLInputElement | HTMLSelectElement>("input,select")!;
  await act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value); field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true })); });
}
const titles = (box: HTMLElement) => [...box.querySelectorAll("h4")].map((heading) => heading.textContent);
async function open() {
  const box = document.createElement("div"); document.body.append(box); const root = createRoot(box); roots.push(root);
  await act(async () => root.render(<ReceiptHistory scope={scope} candidate={null} />)); await click(box, "Past receipts and corrections"); return { box, root };
}

describe("past receipts", () => {
  it("adds older pages below, moves to the first new one and stops at the oldest", async () => {
    history = (params) => Response.json(params.get("cursor") ? page([row(4), row(3)]) : page([row(6), row(5)], { nextCursor: "older" }));
    const { box } = await open(); expect(titles(box)).toEqual(["Producer Wine 6", "Producer Wine 5"]);
    expect(named(box, "Show older receipts")!.className).toContain("min-h-11");
    await click(box, "Show older receipts");
    expect(titles(box)).toEqual(["Producer Wine 6", "Producer Wine 5", "Producer Wine 4", "Producer Wine 3"]);
    expect(document.activeElement?.id).toBe(`receipt-${id(4)}`); expect(named(box, "Show older receipts")).toBeUndefined(); expect(box.textContent).toContain("Showing all 4 receipts.");
  });

  it("shows who corrected a receipt, why, and what became of its count", async () => {
    const gone = { reversed: true, reversedAt: "2026-10-12T00:00:00+00:00", correctionEventId: id(70) };
    const note = { receiptId: id(5), correctedAt: "2026-10-12T00:00:00+00:00", reason: "Typed eight, six came", self: true, role: "receiver" as const, email: null, replacedBy: id(6), countedPackages: 6, countKept: true };
    history = () => Response.json(page([row(6, { correctsReceiptId: id(5) }), row(5, gone), row(4, gone), row(3, gone)], { replacements: [{ receiptId: id(5), replacedBy: id(6) }],
      corrections: { corrections: [note, { ...note, receiptId: id(4), self: false, countKept: false, countedPackages: 1 }, { ...note, receiptId: id(3), self: false, email: "one@example.test", replacedBy: null, countKept: false }], carried: [{ receiptId: id(6), countedPackages: 6 }] } }));
    const { box } = await open(), card = (n: number) => box.querySelector(`#receipt-${id(n)}`)!.closest("article")!.textContent!;
    expect(card(6)).toContain("The earlier count of 6 packages was carried over to this receipt.");
    expect(card(5)).toMatch(/Reversed .* by you/); expect(card(5)).toContain("Why: Typed eight, six came"); expect(card(5)).toContain("It had been counted at 6 packages. That count was carried over");
    expect(card(4)).toMatch(/by a receiver/); expect(card(4)).toContain("counted at 1 package. That count was set aside, so the replacement needed its own count.");
    expect(card(3)).toMatch(/by one@example\.test/); expect(card(3)).toContain("That count was set aside.");
  });

  it("says when the corrections can't load, and never shows them as absent", async () => {
    history = () => Response.json(page([row(5, { reversed: true, reversedAt: "2026-10-12T00:00:00+00:00", correctionEventId: id(70) }), row(4)], { corrections: null }));
    const { box } = await open(); expect(box.textContent?.match(/Who corrected this and why can’t load right now\./g)).toHaveLength(1);
  });

  it("keeps what is loaded when an older page fails, and tries that page again", async () => {
    let fail = true; history = (params) => !params.get("cursor") ? Response.json(page([row(6)], { nextCursor: "older" })) : fail ? Response.json({}, { status: 503 }) : Response.json(page([row(5)]));
    const { box } = await open(); await click(box, "Show older receipts");
    expect(box.textContent).toContain("Older receipts can’t load right now"); expect(titles(box)).toHaveLength(1);
    fail = false; await click(box, "Try again"); expect(titles(box)).toHaveLength(2);
  });

  it("searches by words and days, and ignores a late answer to an earlier search", async () => {
    const waiting: ((response: Response) => void)[] = []; const { box } = await open();
    history = () => new Promise((resolve) => waiting.push(resolve));
    await fill(box, "Wine, producer", "first"); const form = box.querySelector("form")!;
    const submit = () => act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await submit(); await fill(box, "Wine, producer", "second"); await fill(box, "Received up to", "2026-10-31"); await submit();
    await act(async () => { waiting[1](Response.json(page([row(2)]))); waiting[0](Response.json(page([row(1)]))); }); await settle();
    expect(titles(box)).toEqual(["Producer Wine 2"]); expect(asked.at(-1)!.get("q")).toBe("second"); expect(asked.at(-1)!.get("before")).toBe(new Date(2026, 10, 1).toISOString());
  });

  it("does not claim to show every receipt after a narrowed search is cleared while older ones remain", async () => {
    const rows = Array.from({ length: 50 }, (_, index) => row(index + 1));
    history = (params) => Response.json(page(params.get("q") ? [row(1)] : rows, params.get("q") ? {} : { nextCursor: "older" }));
    const { box } = await open(); await fill(box, "Wine, producer", "one");
    await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle();
    expect(titles(box)).toEqual(["Producer Wine 1"]); expect(box.textContent).toContain("Search finished.");
    await fill(box, "Wine, producer", "");
    await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle();
    expect(box.textContent).toContain("Search cleared."); expect(box.textContent).toContain("Showing the newest 50 receipts. Older ones are below.");
    expect(box.textContent).not.toContain("every receipt");
  });

  it("says all receipts are shown when a cleared search has nothing older", async () => {
    history = (params) => Response.json(page(params.get("q") ? [row(1)] : [row(2), row(1)]));
    const { box } = await open(); await fill(box, "Wine, producer", "one");
    await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle();
    await fill(box, "Wine, producer", "");
    await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle();
    expect(box.textContent).toContain("Search cleared."); expect(box.textContent).toContain("Showing all 2 receipts.");
  });

  it("does not say a search was cleared when none was active", async () => {
    const { box } = await open();
    await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle();
    expect(box.textContent).not.toContain("Search cleared.");
  });

  it.each([["is refused", () => Response.json({ code: "STOCK_ALREADY_REVERSED" }, { status: 409 }), "Replace with", "Replaced with"],
    ["gets no answer", () => Response.json({}, { status: 503 }), "Replace with", "Replaced with"],
    ["is recorded", (body: string) => Response.json({ scope: partition, canonicalSubmission: body, status: "committed", result: { version: 1, operationId: id(41), operationKey: JSON.parse(body).operationKey, kind: "replace",
      receiptId: id(9), reversedReceiptId: id(5), eventIds: [id(42), id(43)], committedAt: "2026-10-12T01:00:00Z" } }), "Replaced with", "Replace with"]] as const)(
  "words a replacement as what was asked for until it is recorded, when it %s", async (_name, answer, expected, other) => {
    correction = answer; const { box } = await open();
    await click(box, "Correct this receipt"); await fill(box, "What needs to happen", "replace"); await fill(box, "Find the right wine", "right"); await click(box, "Search"); await click(box, "Use this wine");
    await fill(box, "Why it’s being corrected", "Wrong wine"); await click(box, "Save correction");
    expect(box.textContent).toContain(`${expected} Right Bottle`); expect(box.textContent).not.toContain(`${other} Right Bottle`);
  });

  it("groups one invoice under one heading without claiming a delivery", async () => {
    history = () => Response.json(page([row(6, { sourceRef: "A" }), row(5, { sourceRef: "A", receivedAt: row(6).receivedAt })]));
    const { box } = await open(); expect([...box.querySelectorAll("h3")].filter((heading) => heading.textContent === "A")).toHaveLength(1);
    expect(titles(box)).toHaveLength(2); expect(box.textContent).not.toMatch(/one delivery|same delivery/i);
  });

  it("opens the receipt that replaced one even when it is not loaded, and comes back", async () => {
    history = (params) => Response.json(params.get("receiptId") ? page([row(9, { correctsReceiptId: id(5) })]) : page([row(5, { reversed: true })], { replacements: [{ receiptId: id(5), replacedBy: id(9) }] }));
    const { box } = await open(); await click(box, "Replaced by a later receipt");
    expect(titles(box)).toEqual(["Producer Wine 9"]); expect(document.activeElement?.id).toBe(`receipt-${id(9)}`);
    await click(box, "Back to the list"); expect(titles(box)).toEqual(["Producer Wine 5"]);
  });

  it("goes back to the list, not to the receipt, when the refresh after a correction failed or is still running", async () => {
    const link = { replacements: [{ receiptId: id(5), replacedBy: id(9) }] }, slow: ((response: Response) => void)[] = [];
    const list = () => Response.json(page([row(5, { reversed: true })], link)), linked = () => Response.json(page([row(9, { correctsReceiptId: id(5) })]));
    for (const failing of [true, false]) {
      history = (params) => params.get("receiptId") ? linked() : list(); correction = () => Response.json({ code: "STOCK_REVERSAL_UNAVAILABLE" }, { status: 409 });
      const { box, root } = await open(); await click(box, "Replaced by a later receipt"); await click(box, "Correct this receipt"); await fill(box, "Why it’s being corrected", "Wrong");
      history = (params) => failing ? Response.json({}, { status: 503 }) : params.get("receiptId") ? linked() : new Promise((resolve) => slow.push(resolve));
      await click(box, "Save correction"); expect(titles(box)).toEqual(["Producer Wine 9"]);
      history = (params) => params.get("receiptId") ? linked() : list();
      await click(box, "Back to the list"); slow.splice(0).forEach((answer) => answer(list())); await settle();
      expect(titles(box)).toEqual(["Producer Wine 5"]); expect(box.textContent).not.toContain("Showing one receipt");
      await act(async () => root.unmount()); roots.pop(); box.remove(); localStorage.clear();
    }
  });

  it("stays on the list when Back is pressed while another linked receipt is opening", async () => {
    let answer: (response: Response) => void = () => {};
    history = (params) => params.get("receiptId") === id(9) ? Response.json(page([row(9, { correctsReceiptId: id(5) })], { replacements: [{ receiptId: id(9), replacedBy: id(12) }] }))
      : params.get("receiptId") ? new Promise((resolve) => { answer = resolve; }) : Response.json(page([row(5, { reversed: true })], { replacements: [{ receiptId: id(5), replacedBy: id(9) }] }));
    const { box } = await open(); await click(box, "Replaced by a later receipt"); await click(box, "Replaced by a later receipt");
    await click(box, "Back to the list"); await act(async () => answer(Response.json(page([row(12)])))); await settle();
    expect(titles(box)).toEqual(["Producer Wine 5"]); expect(box.textContent).toContain("Showing the only receipt");
  });

  it("takes every amount off the list, and the rights with it, once any answer comes without costs", async () => {
    history = (params) => Response.json(params.get("receiptId") ? page([row(9)], { permissions: { canReceive: true, canCorrect: false, canReplace: false } })
      : page([row(5, { reversed: true }), row(4)], { costs: [euros(5)], replacements: [{ receiptId: id(5), replacedBy: id(9) }] }));
    const { box } = await open(); expect(box.textContent).toContain("EUR 12.50"); expect(named(box, "Correct this receipt")).toBeDefined();
    await click(box, "Replaced by a later receipt"); expect(box.textContent).not.toMatch(/EUR|cost/i);
    await click(box, "Back to the list"); expect(titles(box)).toHaveLength(2); expect(box.textContent).not.toMatch(/EUR|cost/i); expect(named(box, "Correct this receipt")).toBeUndefined();
  });

  it.each([["one answer has no costs and another fails", 503, 200], ["one answer has no costs and another never comes", 0, 200], ["every read is refused", 403, 403], ["the session has ended", 401, 401]])("takes every amount off when, after a correction, %s", async (_name, receipt, list) => {
    history = () => Response.json(page([row(5), row(4)], { costs: [euros(5), euros(4)] })); correction = () => Response.json({ code: "STOCK_REVERSAL_UNAVAILABLE" }, { status: 409 });
    const { box } = await open(); expect(box.textContent).toContain("EUR 12.50");
    await click(box, "Correct this receipt"); await fill(box, "Why it’s being corrected", "Wrong");
    history = (params) => { const status = params.get("receiptId") ? receipt : list; return !status ? new Promise(() => {}) : status === 200 ? Response.json(page([row(5), row(4)])) : Response.json({}, { status }); };
    await click(box, "Save correction"); expect(titles(box)).toHaveLength(2); expect(box.textContent).not.toMatch(/EUR|cost/i);
    if (receipt) expect(box.textContent).toContain("The list couldn’t be brought up to date");
  });

  it("keeps the amounts when a refresh only fails", async () => {
    history = () => Response.json(page([row(5)], { costs: [euros(5)] })); correction = () => Response.json({ code: "STOCK_REVERSAL_UNAVAILABLE" }, { status: 409 });
    const { box } = await open(); await click(box, "Correct this receipt"); await fill(box, "Why it’s being corrected", "Wrong");
    history = () => Response.json({}, { status: 503 }); await click(box, "Save correction"); expect(box.textContent).toContain("EUR 12.50");
  });

  it("says nothing about costs to a person who may not see them", async () => {
    const { box } = await open(); await click(box, "Correct this receipt"); await fill(box, "What needs to happen", "replace"); await settle();
    expect(box.textContent).not.toMatch(/cost|EUR/i);
  });

  it("saves nothing when a download breaks off", async () => {
    const create = vi.fn(() => "blob:x"); Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
    const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {}); const { box } = await open();
    const cut = new Response(new ReadableStream({ start(controller) { controller.error(new Error("cut")); } }), { headers: { "Content-Type": "text/csv" } });
    vi.mocked(fetch).mockResolvedValueOnce(cut); await click(box, "Download past receipts (CSV)");
    expect(box.textContent).toContain("so no file was saved"); expect(saved).not.toHaveBeenCalled();
    await click(box, "Download past receipts (CSV)"); expect(saved).toHaveBeenCalledOnce(); expect(create).toHaveBeenCalledOnce();
  });
});

describe("replacing a past receipt", () => {
  it("finds the wine inside the form, warns about the visible cost, keeps it out of storage and leaves an unfinished receipt alone", async () => {
    localStorage.setItem("unfinished-receipt", "kept"); history = () => Response.json(page([row(5)], { costs: [euros(5)] }));
    const { box } = await open(); expect(box.textContent).toContain("Cost: EUR 12.50 per package");
    await click(box, "Correct this receipt"); expect(box.textContent).not.toContain("saved without a cost");
    await fill(box, "What needs to happen", "replace"); await settle(); expect(box.textContent).toContain("EUR 12.50 per package. The replacement will be saved without a cost");
    await fill(box, "Find the right wine", "right"); await click(box, "Search"); await click(box, "Use this wine");
    expect(box.textContent).toContain("Right wine: Right Bottle · 2020 · bottle · 750 ml");
    const stored = JSON.stringify({ ...localStorage }); expect(stored).toContain("right bottle"); expect(stored).not.toMatch(/cost|1250|12\.50/i); expect(localStorage.getItem("unfinished-receipt")).toBe("kept");
  });

  it("gives no cost warning when the original has none", async () => {
    history = () => Response.json(page([row(5)], { costs: [] })); const { box } = await open();
    await click(box, "Correct this receipt"); await fill(box, "What needs to happen", "replace"); await settle();
    expect(box.textContent).toContain("No cost recorded"); expect(box.textContent).not.toContain("saved without");
  });

  it("reads the cost again for a saved draft whose receipt is not on screen", async () => {
    history = () => Response.json(page([row(5)], { costs: [euros(5)] })); const first = await open();
    await click(first.box, "Correct this receipt"); await fill(first.box, "What needs to happen", "replace"); await act(async () => first.root.unmount()); roots.pop(); first.box.remove();
    history = (params) => Response.json(params.get("receiptId") === id(5) ? page([row(5)], { costs: [euros(5)] }) : page([row(6)], { nextCursor: "older", costs: [] }));
    const { box } = await open(); await click(box, "Correct a receipt"); expect(box.textContent).toContain("EUR 12.50 per package. The replacement");
  });

  it("holds a replacement, and only that, until the original has been checked for a cost", async () => {
    history = () => Response.json(page([row(5)], { costs: [euros(5)] })); const first = await open();
    await click(first.box, "Correct this receipt"); await fill(first.box, "What needs to happen", "replace"); await fill(first.box, "Find the right wine", "right"); await click(first.box, "Search"); await click(first.box, "Use this wine");
    await fill(first.box, "Why it’s being corrected", "Wrong wine"); await act(async () => first.root.unmount()); roots.pop(); first.box.remove();
    const waiting: ((response: Response) => void)[] = [];
    history = (params) => params.get("receiptId") ? new Promise((resolve) => waiting.push(resolve)) : Response.json(page([row(6)], { nextCursor: "older", costs: [euros(6)] }));
    const { box } = await open(); await click(box, "Correct a receipt"); const save = () => named(box, "Save correction")!;
    expect(box.textContent).toContain("Checking the original for a recorded cost…"); expect(save().disabled).toBe(true); await click(box, "Save correction"); expect(sent).toEqual([]);
    await fill(box, "What needs to happen", "reverse"); expect(save().disabled).toBe(false); await fill(box, "What needs to happen", "replace"); expect(save().disabled).toBe(true);
    await act(async () => waiting.at(-1)!(Response.json(page([row(5)], { costs: [euros(5)] })))); await settle();
    expect(box.textContent).toContain("EUR 12.50 per package. The replacement"); expect(save().disabled).toBe(false);
  });

  it("checks the original again when the right to see costs is lost and given back", async () => {
    history = () => Response.json(page([row(5)], { costs: [] })); const first = await open();
    await click(first.box, "Correct this receipt"); await fill(first.box, "What needs to happen", "replace"); await act(async () => first.root.unmount()); roots.pop(); first.box.remove();
    let costs = false, held = false; const waiting: ((response: Response) => void)[] = [];
    history = (params) => params.get("receiptId") ? held ? new Promise((resolve) => waiting.push(resolve)) : Response.json(page([row(5)], { costs: [] })) : Response.json(page([row(6)], { nextCursor: "older", ...(costs ? { costs: [euros(6)] } : {}) }));
    costs = true; const { box } = await open(); await click(box, "Correct a receipt"); const save = () => named(box, "Save correction")!; expect(save().disabled).toBe(false);
    const search = async () => { await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle(); };
    costs = false; await search(); expect(box.textContent).not.toMatch(/EUR/);
    costs = true; held = true; await search();
    expect(box.textContent).toContain("Checking the original for a recorded cost…"); expect(save().disabled).toBe(true);
    await act(async () => waiting.at(-1)!(Response.json(page([row(5)], { costs: [euros(5)] })))); await settle();
    expect(box.textContent).toContain("EUR 12.50 per package. The replacement"); expect(save().disabled).toBe(false);
  });

  it.each([["fails", () => Response.json({}, { status: 503 }), "We couldn’t check the original", true], ["shows the right is gone", () => Response.json(page([row(5)])), "", false]] as const)("lets a replacement be saved when the cost check %s", async (_name, answer, words, costsStay) => {
    history = () => Response.json(page([row(5)], { costs: [] })); const first = await open();
    await click(first.box, "Correct this receipt"); await fill(first.box, "What needs to happen", "replace"); await act(async () => first.root.unmount()); roots.pop(); first.box.remove();
    history = (params) => params.get("receiptId") ? answer() : Response.json(page([row(6)], { nextCursor: "older", costs: [euros(6)] }));
    const { box } = await open(); await click(box, "Correct a receipt"); await settle();
    expect(named(box, "Save correction")!.disabled).toBe(false); expect(box.textContent).toContain(words); expect(/EUR/.test(box.textContent!)).toBe(costsStay);
  });

  it("retries a replacement with the same bytes, then shows an old receipt as corrected without losing its page", async () => {
    let corrected = false;
    const answer = (body: string) => { const submission = JSON.parse(body); corrected = true; return Response.json({ scope: partition, canonicalSubmission: body, status: "committed", result: { version: 1, operationId: id(41), operationKey: submission.operationKey, kind: "replace",
      receiptId: id(9), reversedReceiptId: id(4), eventIds: [id(42), id(43)], committedAt: "2026-10-12T01:00:00Z" } }); };
    correction = (body) => sent.length === 1 ? Response.json({}, { status: 503 }) : answer(body);
    const old = () => row(4, corrected ? { reversed: true, reversedAt: "2026-10-12T01:00:00Z" } : {}), links = () => corrected ? [{ receiptId: id(4), replacedBy: id(9) }] : [];
    const replacement = row(9, { correctsReceiptId: id(4), receivedAt: "2026-10-20T00:00:00+00:00" });
    history = (params) => Response.json(params.get("receiptId") || params.get("cursor") ? page([old()], { replacements: links() }) : page([...(corrected ? [replacement] : []), row(6)], { nextCursor: "older" }));
    const { box } = await open(); await click(box, "Show older receipts");
    await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label^="Correct this receipt: Producer Wine 4"]')!.click());
    await fill(box, "What needs to happen", "replace"); await fill(box, "Find the right wine", "right"); await click(box, "Search"); await click(box, "Use this wine");
    await fill(box, "Why it’s being corrected", "Wrong wine"); await click(box, "Save correction"); await click(box, "Check and send again");
    expect(sent).toHaveLength(2); expect(sent[1]).toBe(sent[0]); expect(box.textContent).toContain("The correction is recorded");
    expect(titles(box)).toEqual(["Producer Wine 9", "Producer Wine 6", "Producer Wine 4"]); expect(box.textContent).toContain("Replaced by a later receipt");
  });
});
