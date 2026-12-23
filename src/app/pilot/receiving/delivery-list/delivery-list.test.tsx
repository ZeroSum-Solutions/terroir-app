import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../receive-access-api", async (original) => ({ ...await original<typeof import("../receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("../cost-api", async (original) => ({ ...await original<typeof import("../cost-api")>(), loadCostPermission: async () => false }));
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) { const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, onLayoutAnimationComplete: _complete, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { frame: { postRender: () => {} }, motion: { button: element("button"), section: element("section"), span: element("span") } }; });
import { id } from "@/domains/custody/fixtures.test-helper";
import type { ApprovedCatalogRow } from "@/domains/pilot/receiving/types";
import { matchDeliveryRows } from "@/domains/pilot/receiving/match-rows";
import { receiptSubmissionSchema, reviewedPackageSchema } from "@/domains/pilot/receiving/review-draft";
import { ReceivingClient } from "../receiving-client";
import { answerHistory, type Past } from "./past-receipts.test-helper";

const scope = { actorUserId: id(90), businessId: id(1), venueId: id(2), businessName: "Business", venueName: "Venue", role: "staff" };
const wine = (n: number, wineName: string, vintageYear: number | null = 2019): ApprovedCatalogRow => ({ approvalId: id(300 + n), businessId: scope.businessId, venueId: scope.venueId, packageId: id(400 + n), packageKind: "bottle", volumeMl: 750,
  releaseId: id(500 + n), vintageKind: vintageYear === null ? "non_vintage" : "year", vintageYear, wineId: id(600 + n), wineName, producerId: id(700 + n), producerName: "Example Estate", countryCode: null });
type Body = ReturnType<typeof receiptSubmissionSchema.parse>;
let root: Root, container: HTMLDivElement, catalog: ApprovedCatalogRow[], past: Past[] | null, posts: Body[], stock: Map<string, Body>, answers: ("lost" | "never arrived" | "invalid" | "conflict" | "not approved" | null)[], matchStatus: number, matchCalls: number;

/** The server as this screen sees it. The ledger adds stock once per operation key. */
async function server(raw: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(raw), body = init?.body ? JSON.parse(String(init.body)) : null;
  if (url.includes("/receiving/match")) {
    matchCalls += 1; if (matchStatus !== 200) return Response.json({}, { status: matchStatus });
    const matches = await matchDeliveryRows({ scope, rows: body.rows }, { catalog: { listApproved: async () => catalog } });
    return Response.json({ scope, matches: matches.map((match) => ({ ...match, suggestions: match.suggestions.map((suggestion) => ({ ...suggestion, candidate: reviewedPackageSchema.strip().parse(suggestion.candidate) })) })) });
  }
  if (url.includes("/receiving/history")) return past === null ? Response.json({}, { status: 503 }) : answerHistory(url, scope, past);
  if (init?.method === "POST") {
    const submission = receiptSubmissionSchema.parse(body); posts.push(submission); const answer = answers.shift();
    if (answer === "invalid") return Response.json({ message: "Check the product, quantity and reference, then try again." }, { status: 400 });
    if (answer === "conflict") return Response.json({ code: "stock_operation_conflict", message: "This request was already submitted with different details." }, { status: 409 });
    if (answer === "not approved") return Response.json({ code: "stock_approval_unavailable", message: "Pilot data is temporarily unavailable." }, { status: 503 });
    if (answer !== "never arrived") stock.set(submission.operationKey, submission);
    if (answer) throw new Error("No answer");
    return Response.json({ scope, status: "committed", canonicalSubmission: JSON.stringify(submission), receipt: { operationKey: submission.operationKey, receiptId: id(1000 + stock.size), committedAt: "2026-12-22T00:00:00Z" }, balance: null });
  }
  return Response.json({ scope });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear(); catalog = [wine(1, "River Red"), wine(2, "Hill White"), wine(3, "Valley Rose")]; past = []; posts = []; stock = new Map(); answers = []; matchStatus = 200; matchCalls = 0;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(server));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const text = () => container.textContent ?? "";
const find = (label: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.getAttribute("aria-label") ?? element.textContent)?.trim() === label);
async function settle() { for (let turn = 0; turn < 5; turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); }
async function click(label: string) { const target = find(label); if (!target) throw new Error(`Missing ${label}`); if (target.disabled) throw new Error(`Disabled ${label}`); await act(async () => target.click()); await settle(); }
async function type(selector: string, value: string) { const element = container.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector)!; const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement : element instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(prototype.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); }); }
async function tick(label: string) { const box = [...container.querySelectorAll("label")].find((element) => element.textContent?.trim().startsWith(label))!.querySelector<HTMLInputElement>("input")!; await act(async () => box.click()); }
async function mount() { container = document.createElement("div"); document.body.append(container); root = createRoot(container); await act(async () => root.render(<ReceivingClient initialScope={scope} />)); await settle(); }
async function load(list: string) { await mount(); await click("Paste a delivery list"); await type("textarea", list); await click("Load the list"); }
const row = (n: number) => container.querySelector(`[data-delivery-row="${n}"]`)!;
const invoice = "Invoice no\tQty\tVintage\tWine\tProducer\nINV-7\t6\t2019\tRiver Red\tExample Estate\nINV-7\t12\t2019\tHill White\tExample Estate\nINV-7\t3\t2019\tValley Rose\tExample Estate";

describe("receiving a whole delivery", () => {
  it("fills in the matching wines, and saves three rows with three keys only after the last look", async () => {
    await load(invoice);
    expect(row(2).textContent).toContain("Goes in as Example Estate River Red · 2019 · 750 ml bottle"); expect(matchCalls).toBe(1);
    await tick("Select every row"); await click("All arrived as ordered"); await click("Check 3 wines before saving");
    expect(container.querySelector("[data-delivery-check]")!.textContent).toContain("3 wines will go into stock at Venue.");
    expect(container.querySelector("[data-delivery-check]")!.textContent).toContain("12 bottles · Example Estate Hill White · 2019 · 750 ml bottle");
    expect(container.querySelector("[data-repeat-invoice]")).toBeNull(); expect(posts).toEqual([]);
    await click("Save 3 wines to stock");
    expect(posts.map((body) => [body.packageId, body.packageCount, body.sourceRef])).toEqual([[id(401), 6, "INV-7"], [id(402), 12, "INV-7"], [id(403), 3, "INV-7"]]);
    expect(new Set(posts.map((body) => body.operationKey)).size).toBe(3); expect(stock.size).toBe(3);
    expect(text()).toContain("3 wines saved to stock."); expect(text()).toContain("3 saved · 0 none accepted · 0 waiting for an answer · 0 not saved yet");
    expect(document.activeElement).toBe(container.querySelector("[data-delivery-outcome]"));
    expect(find("Save to stock")).toBeUndefined();
  });
  it("lets the person change a wine that was filled in, even when it was the only suggestion", async () => {
    catalog = [wine(1, "River Red")]; await load("Wine,Vintage,Qty,Invoice\nExample Estate River Red,2019,6,INV-7");
    expect(row(2).textContent).toContain("Goes in as Example Estate River Red"); expect(find("Match row 2 to a wine")!.disabled).toBe(false);
    await click("Match row 2 to a wine"); expect(container.querySelector<HTMLInputElement>("#receiving-query")!.value).toContain("River Red"); expect(posts).toEqual([]);
  });
  it("saves only the rows that are selected", async () => {
    await load(invoice); await tick("Row 3:"); await click("All arrived as ordered"); await click("Check 1 wine before saving"); await click("Save 1 wine to stock");
    expect(posts.map((body) => body.packageId)).toEqual([id(402)]); expect(text()).toContain("1 saved · 0 none accepted · 0 waiting for an answer · 2 not saved yet");
  });
  it.each(["lost", "never arrived"] as const)("stops when the answer for row 2 of 3 is %s, and a retry sends the same request and adds stock once", async (kind) => {
    answers = [null, kind];
    await load(invoice); await tick("Select every row"); await click("All arrived as ordered"); await click("Check 3 wines before saving"); await click("Save 3 wines to stock");
    expect(posts).toHaveLength(2); expect(container.querySelector("[data-delivery-outcome]")!.textContent).toContain("1 wine saved to stock. Stopped at row 3:");
    expect(text()).toContain("1 saved · 0 none accepted · 1 waiting for an answer · 1 not saved yet");
    await click("Send row 3 again, then save the other 1");
    expect(posts).toHaveLength(4); expect(posts[2]).toEqual(posts[1]); expect(posts[3].packageId).toBe(id(403));
    expect(stock.size).toBe(3); expect(text()).toContain("3 saved · 0 none accepted · 0 waiting for an answer · 0 not saved yet");
  });
  it("picks up an unanswered row after the page is closed, with the same request", async () => {
    answers = [null, "lost"];
    await load(invoice); await tick("Select every row"); await click("All arrived as ordered"); await click("Check 3 wines before saving"); await click("Save 3 wines to stock");
    await act(async () => root.unmount()); container.remove(); await mount(); expect(container.querySelector('[aria-label="Receipt waiting to be sent again"]')!.textContent).toContain("Hill White"); await click("Paste a delivery list");
    // Nobody knows any more which rows were being saved together, so the last one goes through the check again.
    await click("Send row 3 again"); expect(posts).toHaveLength(3);
    expect(posts[2]).toEqual(posts[1]); expect(stock.size).toBe(2); expect(text()).toContain("2 saved · 0 none accepted · 0 waiting for an answer · 1 not saved yet");
    await tick("Row 4:"); await click("Check 1 wine before saving"); await click("Save 1 wine to stock"); expect(stock.size).toBe(3);
  });
  it("sends nothing for a row with none accepted, and marks it", async () => {
    await load("Wine,Qty,Invoice\nExample Estate River Red 2019 750ml,6,INV-7"); await click("Something differs in row 2");
    await type('[name="arrived"]', "6"); await type('[name="accepted"]', "0"); await type('[name="excluded"]', "6"); await type('[name="disposition"]', "excluded"); await type('[name="note"]', "Corked");
    await tick("Row 2:"); await click("Check 1 wine before saving"); expect(text()).toContain("Nothing will go into stock. 1 wine with none accepted will be marked and add nothing.");
    await click("Mark 1 wine as none accepted");
    expect(posts).toEqual([]); expect(text()).toContain("1 wine marked as none accepted."); expect(text()).toContain("0 saved · 1 none accepted");
  });
  it("saves the accepted part of a short delivery, and leaves a stated difference alone when the rest arrived", async () => {
    await load(invoice); await click("Something differs in row 2");
    await type('[name="arrived"]', "5"); await type('[name="accepted"]', "5"); await type('[name="excluded"]', "0"); await type('[name="disposition"]', "delivery_difference"); await type('[name="note"]', "One missing");
    await tick("Select every row"); await click("All arrived as ordered"); expect(text()).toContain("2 wines marked as arrived in full. Row 2 left as it was");
    await click("Check 3 wines before saving"); await click("Save 3 wines to stock"); expect(posts.map((body) => body.packageCount)).toEqual([5, 12, 3]);
  });
  it("does not fill in a wrong vintage, says what differs, and uses it only when the person chooses it", async () => {
    await load("Wine,Vintage,Qty,Invoice\nExample Estate River Red,2021,6,INV-7");
    expect(row(2).textContent).toContain("Which wine is it?"); expect(row(2).textContent).toContain("Not the same as the list: check the vintage");
    await tick("Row 2:"); await click("All arrived as ordered"); expect(find("Check 1 wine before saving")).toBeUndefined(); expect(row(2).textContent).toContain("Choose the wine that came.");
    await click("Use Example Estate River Red · 2019 · 750 ml bottle for row 2"); expect(row(2).textContent).toContain("Goes in as Example Estate River Red"); expect(row(2).textContent).toContain("check the vintage");
    await click("Check 1 wine before saving"); await click("Save 1 wine to stock"); expect(posts).toHaveLength(1);
  });
  it("warns before saving when the wine already came in on that invoice, and lets the person go on", async () => {
    past = [{ packageId: id(401), sourceRef: "inv 7" }, { packageId: id(402), sourceRef: "INV-7", reversed: true }];
    await load(invoice); await tick("Select every row"); await click("All arrived as ordered"); await click("Check 3 wines before saving");
    const warnings = container.querySelectorAll("[data-repeat-invoice]"); expect(warnings).toHaveLength(1); expect(warnings[0].textContent).toContain("Already received under inv 7: 6 bottles");
    expect(posts).toEqual([]); await click("Go back to the list"); expect(posts).toEqual([]);
    await click("Check 3 wines before saving"); await click("Save 3 wines to stock"); expect(posts).toHaveLength(3);
  });
  /** `count` newer receipts of a wine, under other invoices. */
  const newer = (count: number, n = 401): Past[] => Array.from({ length: count }, (_, index) => ({ packageId: id(n), sourceRef: `PO ${index}` }));
  const failFrom = (failing: (cursor: string | null) => boolean) => vi.mocked(fetch).mockImplementation(async (url, init) => String(url).includes("/receiving/history") && failing(new URL(String(url), "http://localhost").searchParams.get("cursor")) ? Response.json({}, { status: 503 }) : server(url, init));
  it("warns about an earlier receipt that is far beyond the newest page, before saving and again when save is pressed", async () => {
    past = [{ packageId: id(401), sourceRef: "inv 7" }, ...newer(130)]; await load(invoice); await checkAll();
    const warnings = () => container.querySelectorAll("[data-repeat-invoice]"); expect(warnings()).toHaveLength(1); expect(warnings()[0].textContent).toContain("Already received under inv 7: 6 bottles"); expect(text()).not.toContain("Past receipts can’t be read");
    past = [{ packageId: id(402), sourceRef: "INV 7" }, ...past, ...newer(60, 402)]; await click("Save 3 wines to stock");
    expect(posts).toEqual([]); expect(text()).toContain("Nothing was sent: past receipts changed while this was open."); expect(warnings()).toHaveLength(2);
  });
  it("says past receipts can't be read when only the second page fails, also at the second look", async () => {
    past = [{ packageId: id(401), sourceRef: "INV-7" }, ...newer(130)]; await load(invoice); failFrom((cursor) => cursor !== null); await checkAll();
    expect(text()).toContain("Past receipts can’t be read right now, so a delivery that was already saved can’t be spotted."); await click("Go back to the list");
    past = newer(130); failFrom(() => false); await click("Check 3 wines before saving"); expect(text()).not.toContain("Past receipts can’t be read");
    failFrom((cursor) => cursor !== null); await click("Save 3 wines to stock"); expect(posts).toEqual([]); expect(text()).toContain("Past receipts can’t be read right now");
  });
  it("shows every past receipt of a stuck row's wine, or none at all", async () => {
    answers = ["lost", "conflict"]; await load(invoice); await checkAll(); await click("Save 3 wines to stock"); await click("Send row 2 again, then save the other 2");
    past = [{ packageId: id(401), sourceRef: "INV-7" }, ...newer(60), ...newer(200, 402)]; failFrom((cursor) => cursor !== null); await click("Look at past receipts for row 2");
    expect(text()).toContain("so the row stays as it is"); expect(find("Open row 2 for changes")).toBeUndefined();
    failFrom(() => false); await click("Look at past receipts for row 2"); expect(container.querySelectorAll("[data-stuck-row] li")).toHaveLength(61); expect(container.querySelector("[data-stuck-row]")!.textContent).toContain("6 bottles under INV-7");
  });
  it("says so when past receipts can't be read", async () => {
    past = null; await load(invoice); await tick("Select every row"); await click("All arrived as ordered"); await click("Check 3 wines before saving"); expect(text()).toContain("Past receipts can’t be read right now");
  });
  it("lists a row it can't read and a column it doesn't use, and keeps the rest", async () => {
    await load("Wine,Qty,Price,Invoice\nExample Estate River Red 2019,6,20,INV-7\nExample Estate Hill White 2019,a few,20,INV-7");
    const problems = container.querySelector('[aria-label="Rows that could not be read"]')!; expect(problems.textContent).toContain("Row 3"); expect(problems.textContent).toContain("\"a few\" is not a whole number of bottles");
    expect(text()).toContain("Not read from this list: Price."); expect(row(2)).not.toBeNull(); expect(row(3)).toBeNull();
  });
  it("explains a list it can't load at all", async () => { await load("6,River Red\n12,Hill White"); expect(text()).toContain("The first row must name the columns"); expect(container.querySelector("[data-delivery-row]")).toBeNull(); });
  it("still matches by hand when suggestions are not available", async () => {
    matchStatus = 404; await load(invoice); expect(text()).toContain("Suggestions can’t load right now."); expect(find("Match row 2 to a wine")!.disabled).toBe(false);
    matchStatus = 200; await click("Try suggestions again"); expect(row(2).textContent).toContain("Goes in as");
  });
  it("keeps every control at a 44px or larger touch target", async () => {
    await load("Wine,Vintage,Qty,Invoice\nExample Estate River Red,2021,6,INV-7\nExample Estate Hill White,2019,2,INV-7"); await click("Something differs in row 2"); await click("Something differs in row 3"); await tick("Row 3:"); await click("All arrived as ordered"); await click("Check 1 wine before saving");
    const controls = container.querySelectorAll<HTMLElement>("button, input, select, textarea"); expect(controls.length).toBeGreaterThan(20);
    for (const control of controls) { const target = control.getAttribute("type") === "checkbox" ? control.closest("label")! : control; expect(target.className, control.outerHTML).toMatch(/(?:^| )min-h-(?:11|12|32)(?: |$)/); if (control.matches("select, textarea, input:not([type=checkbox]):not([type=file])")) expect(control.className).toContain("text-base"); }
  });
});

async function checkAll(count = 3) { await tick("Select every row"); await click("All arrived as ordered"); await click(`Check ${count} wines before saving`); }
async function reload() { await act(async () => root.unmount()); container.remove(); await mount(); await click("Paste a delivery list"); }
const outcome = () => container.querySelector("[data-delivery-outcome]")?.textContent ?? "";

describe("a delivery the server or the list says no to", () => {
  it("resumes only the rows that were being saved together, not another row that was checked by itself", async () => {
    await load(invoice); await tick("Row 2:"); await click("All arrived as ordered"); await tick("Row 2:");
    await click("Match row 2 to a wine"); await click("These numbers are right"); expect(posts).toEqual([]);
    answers = ["lost"]; await tick("Row 3:"); await tick("Row 4:"); await click("All arrived as ordered"); await click("Check 2 wines before saving"); await click("Save 2 wines to stock");
    await click("Send row 3 again, then save the other 1");
    expect([...stock.values()].map((body) => body.packageId)).toEqual([id(402), id(403)]); expect(text()).toContain("2 saved · 0 none accepted · 0 waiting for an answer · 1 not saved yet");
  });
  it.each([["invalid", "Check the product, quantity and reference"], ["not approved", "This wine is no longer approved"]] as const)("opens row 3 again when it is refused as %s, saves the others, and stays open after a reload", async (kind, words) => {
    answers = [null, kind]; await load(invoice); await checkAll(); await click("Save 3 wines to stock");
    expect(posts).toHaveLength(3); expect([...stock.values()].map((body) => body.packageId)).toEqual([id(401), id(403)]);
    expect(outcome()).toContain("2 wines saved to stock. Row 3 was not saved: "); expect(outcome()).toContain(words); expect(outcome()).toContain("Nothing was added to stock for it"); expect(outcome()).not.toContain("may already be in stock");
    const open = async () => { expect(text()).toContain("2 saved · 0 none accepted · 0 waiting for an answer · 1 not saved yet"); expect(find("Match row 3 to a wine")!.disabled).toBe(false); expect(find("Clear this list")!.disabled).toBe(false); };
    await open(); await reload(); await open();
    await tick("Row 3:"); await click("Check 1 wine before saving"); await click("Save 1 wine to stock"); expect(stock.size).toBe(3);
  });
  it("opens a waiting row again when its approval turns out to be gone, and goes on with the rest", async () => {
    answers = ["never arrived", "not approved"]; await load(invoice); await checkAll(); await click("Save 3 wines to stock"); await click("Send row 2 again, then save the other 2");
    expect(stock.size).toBe(2); expect(text()).toContain("2 saved · 0 none accepted · 0 waiting for an answer · 1 not saved yet");
  });
  it.each(["conflict", "invalid"] as const)("lets the person open a waiting row that is refused as %s only after past receipts are shown, and sends nothing by itself", async (kind) => {
    answers = ["lost", kind]; await load(invoice); await checkAll(); await click("Save 3 wines to stock"); await click("Send row 2 again, then save the other 2");
    expect(outcome()).toContain("may already be in stock"); expect(find("Send row 2 again, then save the other 2")).toBeUndefined(); expect(find("Open row 2 for changes")).toBeUndefined();
    past = null; await click("Look at past receipts for row 2"); expect(text()).toContain("so the row stays as it is"); expect(find("Open row 2 for changes")).toBeUndefined();
    past = [{ packageId: id(401), sourceRef: "INV-7" }, { packageId: id(402), sourceRef: "INV-1" }]; await click("Look at past receipts for row 2");
    expect(container.querySelector("[data-stuck-row]")!.textContent).toContain("6 bottles under INV-7"); expect(container.querySelector("[data-stuck-row]")!.textContent).not.toContain("INV-1");
    await click("Open row 2 for changes"); expect(posts).toHaveLength(2); expect(text()).toContain("0 waiting for an answer · 3 not saved yet"); expect(container.querySelector("[data-stuck-row]")).toBeNull();
    await reload(); expect(text()).toContain("0 waiting for an answer · 3 not saved yet");
    await tick("Row 2:"); await click("Check 1 wine before saving"); expect(container.querySelector("[data-repeat-invoice]")!.textContent).toContain("Already received under INV-7");
    await click("Save 1 wine to stock"); expect(posts).toHaveLength(3); expect(posts[2].operationKey).not.toBe(posts[0].operationKey);
  });
  it("reads past receipts again when the person presses save, and asks once more when something new turned up", async () => {
    await load(invoice); await checkAll(); expect(container.querySelector("[data-repeat-invoice]")).toBeNull();
    past = [{ packageId: id(401), sourceRef: "INV-7" }]; await click("Save 3 wines to stock");
    expect(posts).toEqual([]); expect(text()).toContain("Nothing was sent: past receipts changed while this was open."); expect(container.querySelectorAll("[data-repeat-invoice]")).toHaveLength(1);
    await click("Save 3 wines to stock"); expect(posts).toHaveLength(3);
  });
  it("closes the last look when a row outside it changes", async () => {
    await load(invoice); await tick("Row 2:"); await click("Match row 3 to a wine"); await click("All arrived as ordered"); await click("Check 1 wine before saving"); expect(container.querySelector("[data-delivery-check]")).not.toBeNull();
    await type("#receiving-source-ref, [name=sourceRef]", "INV-8"); expect(container.querySelector("[data-delivery-check]")).toBeNull(); expect(posts).toEqual([]);
  });
  it("takes back a wine it filled in when the row becomes a substitution, and does not fill it in again", async () => {
    await load(invoice); expect(row(2).textContent).toContain("Goes in as"); await click("Something differs in row 2"); await type('[name="disposition"]', "substitution"); await settle();
    expect(row(2).textContent).toContain("Choose the wine that came instead."); expect(row(2).textContent).not.toContain("Goes in as"); expect(row(3).textContent).toContain("Goes in as");
    await reload(); expect(row(2).textContent).not.toContain("Goes in as");
    await click("Use Example Estate River Red · 2019 · 750 ml bottle for row 2"); expect(row(2).textContent).toContain("Goes in as");
    // The person chose that one, so it stays.
    await reload(); expect(row(2).textContent).toContain("Goes in as");
  });
  it("offers wines for the supplier's own words, and fills nothing in once the person searched for something else", async () => {
    matchStatus = 404; await load(invoice); await click("Match row 2 to a wine"); await type("#receiving-query", "Hill White"); await click("Match row 3 to a wine");
    matchStatus = 200; await click("Try suggestions again");
    expect(row(2).textContent).not.toContain("Goes in as"); expect(find("Use Example Estate River Red · 2019 · 750 ml bottle for row 2")).toBeDefined(); expect(row(4).textContent).toContain("Goes in as");
  });
  it("does not show how the last list went over a new one", async () => {
    await load(invoice); await checkAll(); await click("Save 3 wines to stock"); expect(outcome()).toContain("3 wines saved"); expect(row(2).textContent).toContain("6 bottles of Example Estate River Red");
    await click("Clear this list"); await type("textarea", invoice); await click("Load the list"); expect(outcome()).toBe("");
  });
  it("shows the supplier's own words beside the wine in the last look", async () => {
    await load("Wine,Vintage,Qty,Invoice\nExample Est River Red,2019,6,INV-7"); await click("Use Example Estate River Red · 2019 · 750 ml bottle for row 2"); await tick("Row 2:"); await click("All arrived as ordered"); await click("Check 1 wine before saving");
    expect(container.querySelector("[data-delivery-check]")!.textContent).toContain("on the list: Example Est River Red 2019");
  });
  it("says there is nothing to load when only separators are pasted", async () => { await load(",,"); expect(text()).toContain("There is nothing to load yet."); });
});

describe("a new restaurant entering its opening stock", () => {
  const SIDES = ["North", "South", "Upper", "Lower", "Old", "Stone", "River", "Forest", "Morning", "Evening"], PLACES = ["Hill", "Meadow", "Orchard", "Terrace", "Ridge", "Garden", "Quarry", "Chapel", "Bridge", "Mill"];
  const parcel = (index: number) => `${SIDES[index % 10]} ${PLACES[Math.floor(index / 10) % 10]}`;
  const cellar = (count: number) => ["Producer,Wine,Vintage,Size,On hand", ...Array.from({ length: count }, (_, index) => `Example Estate,${parcel(index)},2019,750 ml,${index % 9 + 1}`)].join("\n");
  const parcels = (count: number) => Array.from({ length: count }, (_, index) => wine(index, parcel(index)));

  it("enters a full sheet of 100 wines in one pass, each once, under a name the person typed", async () => {
    catalog = parcels(100); await load(cellar(100)); await tick("Select every row"); await click("All arrived as ordered");
    // No invoice number is made up: the rows wait until the person names the stock.
    expect(find("Select the wines to save")!.disabled).toBe(true); expect(row(2).textContent).toContain("Enter the invoice or delivery note number.");
    await type('[name="list-invoice"]', "Opening stock"); await click("Use for every row"); await click("Check 100 wines before saving"); expect(posts).toEqual([]);
    await click("Save 100 wines to stock"); for (let turn = 0; turn < 200 && !text().includes("100 saved"); turn += 1) await settle();
    expect(posts).toHaveLength(100); expect(stock.size).toBe(100); expect(new Set(posts.map((body) => body.packageId)).size).toBe(100); expect(posts.every((body) => body.sourceRef === "Opening stock")).toBe(true);
    expect(posts.reduce((total, body) => total + body.packageCount, 0)).toBe(Array.from({ length: 100 }, (_, index) => index % 9 + 1).reduce((total, count) => total + count, 0));
    expect(text()).toContain("100 wines saved to stock.");
  }, 60_000);
  it("asks for a larger cellar to be split instead of loading part of it", async () => { await load(cellar(240)); expect(text()).toContain("This list has 240 rows. Load up to 100 at a time"); expect(container.querySelector("[data-delivery-row]")).toBeNull(); });
  it("takes the next part after the first is saved, and warns if the first part is loaded again", async () => {
    catalog = parcels(2); const enter = async () => { await tick("Select every row"); await click("All arrived as ordered"); await type('[name="list-invoice"]', "Opening stock"); await click("Use for every row"); await click("Check 2 wines before saving"); };
    await load(cellar(2)); await enter(); await click("Save 2 wines to stock"); past = posts.map((body) => ({ packageId: body.packageId, sourceRef: body.sourceRef }));
    await click("Clear this list"); await type("textarea", cellar(2)); await click("Load the list"); await enter();
    expect(container.querySelectorAll("[data-repeat-invoice]")).toHaveLength(2); expect(text()).toContain("2 wines may already be in stock."); expect(posts).toHaveLength(2);
  });
  it("finds every repeat in a delivery with more wines than one request may name", async () => {
    catalog = parcels(50); past = catalog.map((item) => ({ packageId: item.packageId, sourceRef: "Opening stock" })); await load(cellar(50)); await tick("Select every row"); await click("All arrived as ordered");
    await type('[name="list-invoice"]', "Opening stock"); await click("Use for every row"); await click("Check 50 wines before saving"); expect(container.querySelectorAll("[data-repeat-invoice]")).toHaveLength(50); expect(text()).not.toContain("Past receipts can’t be read");
  });
  it("leaves a wine that is not in the catalog unsaved, without holding up the rest", async () => {
    catalog = parcels(1); await load(`${cellar(1)}\nOther House,Unknown Wine,2015,750 ml,4`); await tick("Select every row"); await click("All arrived as ordered"); await type('[name="list-invoice"]', "Opening stock"); await click("Use for every row");
    expect(row(3).textContent).toContain("No suggestion for this row. Match it by hand."); expect(text()).toContain("Row 3 of your selection is not ready.");
    await click("Check 1 wine before saving"); await click("Save 1 wine to stock"); expect(posts).toHaveLength(1); expect(text()).toContain("1 not saved yet");
  });
});

describe("a row that was fine when it was made", () => {
  const again = async () => { await act(async () => root.unmount()); container.remove(); await mount(); await click("Paste a delivery list"); };
  it("stops a wine that got a copy in the catalog after it was chosen, but still sends an unanswered receipt again", async () => {
    await load(invoice); await tick("Row 2:"); await click("All arrived as ordered");
    catalog = [...catalog, { ...wine(1, "River Red"), approvalId: id(350), packageId: id(450) }]; await again(); await tick("Row 2:");
    expect(row(2).textContent).toContain("The catalog lists this wine more than once"); expect(text()).toContain("Row 2 of your selection is not ready."); expect(find("Select the wines to save")!.disabled).toBe(true);
    catalog = catalog.slice(0, 3); await again(); await tick("Row 2:"); await click("Check 1 wine before saving"); answers = ["lost"]; await click("Save 1 wine to stock"); expect(posts).toHaveLength(1);
    catalog = [...catalog, { ...wine(1, "River Red"), approvalId: id(350), packageId: id(450) }]; await again(); await click("Send row 2 again"); expect(posts).toHaveLength(2); expect(posts[1]).toEqual(posts[0]); expect(stock.size).toBe(1);
  });
  it("asks to count again where a list loaded earlier has a unit nobody could read", async () => {
    await load("Producer,Wine,Vintage,Qty,Unit,Invoice\nExample Estate,River Red,2019,2,bottle,INV-7\nExample Estate,Hill White,2019,3,bottle,INV-7"); await tick("Select every row"); await click("All arrived as ordered");
    await click("Match row 2 to a wine"); await click("These numbers are right"); expect(find("Save to stock")!.disabled).toBe(false);
    const key = Object.keys(localStorage).find((name) => name.includes(":delivery:"))!, kept = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...kept, sourceText: kept.sourceText.replace("2,bottle", "2,\u7bb1") })); await again();
    expect(find("Save to stock")!.disabled).toBe(true); expect(text()).toContain("Check this count against the delivery before you go on.");
    await tick("Row 2:"); await tick("Row 3:"); expect(row(2).textContent).toContain("may not count single bottles"); expect(row(3).textContent).not.toContain("may not count single bottles");
    expect(find("Check 1 wine before saving")).toBeDefined(); await tick("The numbers of row 2 count single bottles"); expect(find("Check 2 wines before saving")).toBeDefined();
    // Another number is another count: the tick was for the one before it.
    await click("Something differs in row 2"); await type('[data-delivery-row="2"] [name="planned"]', "4"); expect(find("Check 2 wines before saving")).toBeUndefined();
    await type('[data-delivery-row="2"] [name="planned"]', "2"); expect(find("Check 2 wines before saving")).toBeUndefined();
    await tick("The numbers of row 2 count single bottles"); await click("Check 2 wines before saving"); await click("Save 2 wines to stock"); expect(posts.map((body) => body.packageCount)).toEqual([2, 3]);
  });
  it("brings back a correction this device could not save after the person looked at another tab", async () => {
    past = [{ packageId: id(401), sourceRef: "INV-7" }]; await mount(); await click("Past receipts and corrections"); await act(async () => container.querySelector<HTMLButtonElement>('[aria-label^="Correct this receipt"]')!.click()); await settle();
    const write = localStorage.setItem.bind(localStorage), full = vi.spyOn(localStorage, "setItem").mockImplementation((name, value) => { if (name.includes("correction")) throw new Error("full"); write(name, value); });
    const reason = () => [...container.querySelectorAll("label")].find((label) => label.textContent?.startsWith("Why it’s being corrected"))!.querySelector("input")!; reason().id = "why"; await type("#why", "Wrong wine");
    expect(text()).toContain("What you entered is still here."); await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); }); await settle();
    expect(reason().value).toBe("Wrong wine"); expect(text()).toContain("What you entered is still here."); full.mockRestore(); await click("Try saving on this device again"); expect(JSON.stringify({ ...localStorage })).toContain("Wrong wine");
  });
});
