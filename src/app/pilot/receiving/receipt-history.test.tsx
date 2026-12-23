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
const wine = { approvalId: id(801), packageId: id(31), producerName: "Right", wineName: "Bottle", vintageKind: "year" as const, vintageYear: 2020, packageKind: "bottle", volumeMl: 750, countryCode: "FR", canonicalIdentity: "right bottle 2020 750 ml" };
const page = (rows: ReceiptHistoryRow[], patch: Partial<ReceiptHistoryPage> = {}): ReceiptHistoryPage => ({ scope: partition, permissions: { canReceive: true, canCorrect: true, canReplace: true }, rows, replacements: [], nextCursor: null, ...patch });
const euros = (receipt: number) => ({ receiptId: id(receipt), cost: { costMinor: "1250", currency: "EUR" as const, basis: "per_package" as const } });

type Reply = Response | Promise<Response>;
let history: (params: URLSearchParams) => Reply; let correction: (body: string) => Reply; let asked: URLSearchParams[]; let sent: string[]; let found: () => Reply;
const roots: Root[] = [];
beforeEach(() => {
  localStorage.clear(); asked = []; sent = []; found = () => Response.json({ scope, result: { kind: "ambiguous", confirmable: false, reason: "no_exact_identity", candidates: [wine] } }); history = () => Response.json(page([row(5)])); correction = () => Response.json({}, { status: 503 });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (address: string, init: RequestInit) => {
    const url = new URL(address, "http://localhost");
    if (url.pathname.endsWith("/history")) { asked.push(url.searchParams); return history(url.searchParams); }
    if (url.pathname.endsWith("/lookup")) return found();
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
    await fill(box, "Find the right wine", "right"); await click(box, "Find wine"); await click(box, "Use this wine");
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
    await click(first.box, "Correct this receipt"); await fill(first.box, "What needs to happen", "replace"); await fill(first.box, "Find the right wine", "right"); await click(first.box, "Find wine"); await click(first.box, "Use this wine");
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
    await fill(box, "What needs to happen", "replace"); await fill(box, "Find the right wine", "right"); await click(box, "Find wine"); await click(box, "Use this wine");
    await fill(box, "Why it’s being corrected", "Wrong wine"); await click(box, "Save correction"); await click(box, "Check and send again");
    expect(sent).toHaveLength(2); expect(sent[1]).toBe(sent[0]); expect(box.textContent).toContain("The correction is recorded");
    expect(titles(box)).toEqual(["Producer Wine 9", "Producer Wine 6", "Producer Wine 4"]); expect(box.textContent).toContain("Replaced by a later receipt");
  });

  it("doesn't offer a replacement the catalog lists twice, also in a short search", async () => {
    const copy = { ...wine, approvalId: id(802), packageId: id(32), wineName: "Other", canonicalIdentity: "right other 2020 750 ml" };
    found = () => Response.json({ scope, result: { kind: "ambiguous", confirmable: false, reason: "no_exact_identity", candidates: [wine, copy], duplicates: [copy.approvalId] } });
    const { box } = await open(); await click(box, "Correct this receipt"); await fill(box, "What needs to happen", "replace"); await fill(box, "Find the right wine", "right"); await click(box, "Find wine");
    expect([...box.querySelectorAll("button")].filter((button) => button.textContent === "Use this wine").map((button) => button.getAttribute("aria-label"))).toEqual([expect.stringContaining("Right Bottle")]);
    expect(box.textContent).toContain("The catalog lists this wine more than once");
  });
});

describe("a correction says and does only what was checked", () => {
  const refusal = (code: string, status: number) => () => Response.json({ code, message: "No." }, { status });
  const committed = (body: string) => { const submission = JSON.parse(body); return Response.json({ scope: partition, canonicalSubmission: body, status: "committed", result: { version: 1, operationId: id(41), operationKey: submission.operationKey, kind: "reverse", receiptId: null, reversedReceiptId: submission.receiptId, eventIds: [id(42)], committedAt: "2026-10-12T01:00:00Z" } }); };
  const two = () => [row(5), row(5, { packageId: id(31), wineName: "Second wine", packageCount: 3 })];
  async function reopen(first: { box: HTMLElement; root: Root }) { await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1); first.box.remove(); return open(); }
  async function draft(box: HTMLElement) { await click(box, "Correct this receipt"); await fill(box, "Why it’s being corrected", "Wrong"); }

  it("offers no correction for a receipt with several wines, and says why", async () => {
    history = () => Response.json(page(two())); const { box } = await open();
    expect(named(box, "Correct this receipt")).toBeUndefined(); expect(box.textContent).toContain("This receipt holds 2 wines. A correction would take all of them back, so it can’t be corrected here yet.");
    history = () => Response.json(page(two(), { permissions: { canReceive: true, canCorrect: false, canReplace: false } })); const other = await open(); expect(other.box.textContent).not.toContain("A correction would");
  });
  it.each([["holds more wines", () => Response.json(page(two())), "This receipt holds 2 wines"], ["can't be read", () => Response.json({}, { status: 503 }), "so nothing was sent. Try again."], ["is gone", () => Response.json(page([])), "isn’t in this venue’s history"]] as const)("sends nothing for a saved draft whose receipt %s", async (_name, answer, words) => {
    const first = await open(); await draft(first.box);
    history = (params) => params.get("receiptId") ? answer() : Response.json(page([row(6)], { nextCursor: "older" }));
    const { box } = await reopen(first); await click(box, "Correct a receipt"); await click(box, "Save correction");
    expect(sent).toEqual([]); expect(box.textContent).toContain(words); expect(named(box, "Save correction")!.disabled).toBe(false);
  });
  it("sounds done only when the correction is confirmed", async () => {
    const { box } = await open(); await draft(box); await click(box, "Save correction");
    expect(box.textContent).toContain("asked to take it back out of stock"); expect(box.textContent).not.toContain("taken back out of stock");
    correction = refusal("STOCK_REVERSAL_UNAVAILABLE", 409); await click(box, "Check and send again");
    expect(box.textContent).toContain("Correction refused"); expect(box.textContent).not.toContain("taken back out of stock");
    await click(box, "Clear and reload receipts"); correction = committed; await click(box, "Save correction"); expect(box.textContent).toContain("taken back out of stock");
  });
  it("opens an unusable correction again when it was never sent before", async () => {
    correction = refusal("STOCK_COMMAND_INVALID", 400); const { box } = await open(); await draft(box); await click(box, "Save correction");
    expect(box.textContent).toContain("This correction can’t be used as it is, and stock didn’t change."); await click(box, "Clear and reload receipts");
    expect(named(box, "Save correction")!.disabled).toBe(false); expect(box.textContent).not.toContain("Correction not confirmed yet");
  });
  it.each([["was not taken back", () => Response.json(page([row(5)])), "stock didn’t change", false], ["was taken back", () => Response.json(page([row(5, { reversed: true })])), "This receipt has already been taken back", false], ["can't be read", () => Response.json({}, { status: 503 }), "It may already be recorded", true]] as const)("settles an unanswered correction that became unusable by reading the receipt, which %s", async (_name, answer, words, kept) => {
    const { box } = await open(); await draft(box); await click(box, "Save correction");
    history = (params) => params.get("receiptId") ? answer() : Response.json(page([row(5)])); correction = refusal("STOCK_COMMAND_INVALID", 400); await click(box, "Check and send again");
    expect(box.textContent).toContain(words); expect(named(box, "Check and send again") !== undefined).toBe(kept); expect(sent[1]).toBe(sent[0]);
  });
  it("drops the found wines as soon as the search text changes", async () => {
    const { box } = await open(); await click(box, "Correct this receipt"); await fill(box, "What needs to happen", "replace");
    await fill(box, "Find the right wine", "red"); await click(box, "Find wine"); expect(named(box, "Use this wine")).toBeDefined();
    await fill(box, "Find the right wine", "white"); expect(named(box, "Use this wine")).toBeUndefined();
    let answer = (_: Response) => {}; const late = found(); found = () => new Promise((resolve) => { answer = resolve; }); await click(box, "Find wine"); await fill(box, "Find the right wine", "rose");
    await act(async () => answer(await late)); await settle(); expect(named(box, "Use this wine")).toBeUndefined(); expect(named(box, "Find wine")!.disabled).toBe(false);
  });
  it("keeps the last change on screen when the device can't save it, and saves that one on the next try", async () => {
    const { box } = await open(); await draft(box); const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await fill(box, "Why it’s being corrected", "Wrong wine"); const reason = () => [...box.querySelectorAll("label")].find((label) => label.textContent?.startsWith("Why it’s"))!.querySelector("input")!.value;
    expect(reason()).toBe("Wrong wine"); expect(box.textContent).toContain("What you entered is still here."); expect(named(box, "Save correction")!.disabled).toBe(true);
    full.mockRestore(); await click(box, "Try saving on this device again"); expect(reason()).toBe("Wrong wine"); expect(JSON.stringify({ ...localStorage })).toContain("Wrong wine"); expect(named(box, "Save correction")!.disabled).toBe(false);
  });
  it("doesn't write over a change made in another window, and says so", async () => {
    const one = await open(); await click(one.box, "Correct this receipt"); const other = await open(); await click(other.box, "Correct a receipt");
    await fill(one.box, "Invoice or reference", "CORRECT-12"); await fill(other.box, "Why it’s being corrected", "Late");
    expect(JSON.stringify({ ...localStorage })).toContain("CORRECT-12"); expect(other.box.textContent).toContain("changed in another window, so your last change here wasn’t kept");
    await fill(other.box, "Why it’s being corrected", "Late"); const kept = JSON.stringify({ ...localStorage }); expect(kept).toContain("CORRECT-12"); expect(kept).toContain("Late");
    await click(one.box, "Save correction"); expect(sent).toEqual([]);
  });
});

describe("an open list keeps up", () => {
  it("still says it is behind after an older page loads, until it was read again", async () => {
    history = () => Response.json(page([row(6)], { nextCursor: "older" })); correction = () => Response.json({ code: "STOCK_REVERSAL_UNAVAILABLE" }, { status: 409 });
    const { box } = await open(); await click(box, "Correct this receipt"); await fill(box, "Why it’s being corrected", "Wrong");
    history = () => Response.json({}, { status: 503 }); await click(box, "Save correction"); expect(box.textContent).toContain("couldn’t be brought up to date");
    history = () => Response.json(page([row(4)])); await click(box, "Show older receipts"); expect(titles(box)).toHaveLength(2); expect(box.textContent).toContain("couldn’t be brought up to date");
    history = (params) => Response.json(page([row(6, params.get("receiptId") ? { reversed: true } : {})], { nextCursor: "older" })); asked = []; await click(box, "Try again");
    expect(box.textContent).not.toContain("couldn’t be brought up to date"); expect(asked.map((params) => params.get("receiptId"))).toEqual([null, id(6)]); expect(box.textContent).toContain("Reversed");
  });
  it("never claims to show every receipt while there are older ones", async () => {
    history = () => Response.json(page([row(6)], { nextCursor: "older" })); const { box } = await open(); await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle();
    expect(box.textContent).toContain("Showing the newest 1 receipt. Older ones are below."); expect(box.textContent).not.toMatch(/every receipt/i);
  });
  it("reads again after each receipt saved on the same screen, and keeps the search", async () => {
    history = () => Response.json(page([])); const { box, root } = await open(); await fill(box, "Wine, producer", "red"); await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle();
    history = () => Response.json(page([row(7)])); asked = []; await act(async () => root.render(<ReceiptHistory scope={scope} candidate={null} saved={1} />)); await settle();
    expect(titles(box)).toEqual(["Producer Wine 7"]); expect(asked.map((params) => params.get("q"))).toEqual(["red"]);
  });
});

describe("what changed while the person was busy", () => {
  it("says that the list is behind when a search cut its refresh short and then failed", async () => {
    history = () => Response.json(page([row(6)], { nextCursor: "older" })); correction = () => Response.json({ code: "STOCK_REVERSAL_UNAVAILABLE" }, { status: 409 });
    const { box } = await open(); await click(box, "Correct this receipt"); await fill(box, "Why it’s being corrected", "Wrong");
    history = () => new Promise(() => {}); await click(box, "Save correction");
    const search = async () => { await act(async () => { box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle(); };
    history = () => Response.json({}, { status: 503 }); await search(); history = () => Response.json(page([row(4)])); await click(box, "Show older receipts");
    expect(titles(box)).toHaveLength(2); expect(box.textContent).toContain("couldn’t be brought up to date");
    history = () => Response.json(page([row(6)])); await search(); expect(box.textContent).not.toContain("couldn’t be brought up to date");
  });
  it("takes back a replacement that the catalog now lists twice, and checks the one from the receiving form first", async () => {
    const { box, root } = await open(), twice = () => Response.json({ scope, result: { kind: "ambiguous", confirmable: false, reason: "duplicate_identity", candidates: [wine, { ...wine, approvalId: id(802) }] } });
    await click(box, "Correct this receipt"); await fill(box, "What needs to happen", "replace"); await fill(box, "Find the right wine", "right"); await click(box, "Find wine"); await click(box, "Use this wine"); expect(box.textContent).toContain("Right wine: Right Bottle");
    found = twice; await fill(box, "Find the right wine", "right"); await click(box, "Find wine"); expect(box.textContent).toContain("Right wine: none chosen yet"); expect(box.textContent).toContain("The catalog lists this wine more than once");
    await act(async () => root.render(<ReceiptHistory scope={scope} candidate={wine} />)); await click(box, "Use the wine chosen in the receiving form"); expect(box.textContent).toContain("Right wine: none chosen yet"); expect(box.textContent).toContain("none can be chosen here");
    let answer: (response: Response) => void = () => {}; found = () => new Promise((resolve) => { answer = resolve; });
    await act(async () => named(box, "Use the wine chosen in the receiving form")!.click()); await fill(box, "Why it’s being corrected", "Typed meanwhile");
    await act(async () => answer(Response.json({ scope, result: { kind: "exact", confirmable: true, candidate: wine } }))); await settle();
    expect(box.textContent).toContain("Right wine: Right Bottle"); expect(JSON.stringify({ ...localStorage })).toContain("Typed meanwhile");
  });
  describe("while the catalog is asked about the wine from the receiving form", () => {
    const other = { ...wine, approvalId: id(803), packageId: id(33), wineName: "Other", canonicalIdentity: "right other 2020 750 ml" };
    const exact = (candidate: typeof wine) => Response.json({ scope, result: { kind: "exact", confirmable: true, candidate } });
    /** A replacement with its answer about the receiving form's wine still on the way. */
    async function asking() {
      const { box, root } = await open(); await click(box, "Correct this receipt"); await fill(box, "What needs to happen", "replace"); await fill(box, "Why it’s being corrected", "Wrong wine");
      found = () => exact(other); await fill(box, "Find the right wine", "other"); await click(box, "Find wine"); await click(box, "Use this wine"); expect(box.textContent).toContain("Right wine: Right Other");
      await fill(box, "Find the right wine", "other"); await click(box, "Find wine");
      let answer: (response: Response) => void = () => {}; found = () => new Promise((resolve) => { answer = resolve; });
      await act(async () => root.render(<ReceiptHistory scope={scope} candidate={wine} />)); await act(async () => named(box, "Use the wine chosen in the receiving form")!.click());
      return { box, arrive: async () => { await act(async () => answer(exact(wine))); await settle(); } };
    }
    it("doesn't save the correction until the answer is there", async () => {
      const { box, arrive } = await asking(); expect(named(box, "Save correction")!.disabled).toBe(true);
      await arrive(); expect(named(box, "Save correction")!.disabled).toBe(false); expect(box.textContent).toContain("Right wine: Right Bottle"); expect(sent).toEqual([]);
    });
    it.each(["chosen", "searched", "closed"])("ignores the answer once another wine was %s", async (how) => {
      const { box, arrive } = await asking();
      if (how === "chosen") await click(box, "Use this wine"); else if (how === "searched") await fill(box, "Find the right wine", "another"); else await fill(box, "What needs to happen", "reverse");
      expect(named(box, "Save correction")!.disabled).toBe(false); await arrive(); if (how === "closed") await fill(box, "What needs to happen", "replace");
      expect(box.textContent).toContain("Right wine: Right Other"); expect(box.textContent).not.toContain("Right wine: Right Bottle");
    });
    it("asks about the right wine once more before the first send, and sends nothing when it is listed twice", async () => {
      const { box, arrive } = await asking(); await arrive();
      found = () => Response.json({ scope, result: { kind: "ambiguous", confirmable: false, reason: "duplicate_identity", candidates: [wine, { ...wine, approvalId: id(802) }] } });
      await click(box, "Save correction"); expect(sent).toEqual([]); expect(box.textContent).toContain("Nothing was sent. The catalog lists this wine more than once");
      found = () => exact(wine); await click(box, "Save correction"); expect(sent).toHaveLength(1); expect(JSON.parse(sent[0])).toMatchObject({ replacement: { approvalId: wine.approvalId } });
    });
  });
});
