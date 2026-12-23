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
let root: Root, container: HTMLDivElement, catalog: ApprovedCatalogRow[], past: Past[] | null, posts: Body[], stock: Map<string, Body>, answers: ("lost" | "never arrived" | "invalid" | "conflict" | "not approved" | null)[], matchStatus: number;

/** The server as this screen sees it. The ledger adds stock once per operation key. */
async function server(raw: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(raw), body = init?.body ? JSON.parse(String(init.body)) : null;
  if (url.includes("/receiving/match")) {
    if (matchStatus !== 200) return Response.json({}, { status: matchStatus });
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
  localStorage.clear(); sessionStorage.clear(); catalog = [wine(1, "River Red"), wine(2, "Hill White"), wine(3, "Valley Rose")]; past = []; posts = []; stock = new Map(); answers = []; matchStatus = 200;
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
async function load(list: string) { await mount(); await click("Paste a delivery list"); await type("textarea", list); await tick("The numbers in this list count single containers"); await click("Load the list"); }
const row = (n: number) => container.querySelector(`[data-delivery-row="${n}"]`)!;
const invoice = "Invoice no\tQty\tVintage\tWine\tProducer\nINV-7\t6\t2019\tRiver Red\tExample Estate\nINV-7\t12\t2019\tHill White\tExample Estate\nINV-7\t3\t2019\tValley Rose\tExample Estate";

async function checkAll(count = 3) { await tick("Select every row"); await click("All arrived as ordered"); await click(`Check ${count} wines before saving`); }
async function reload() { await act(async () => root.unmount()); container.remove(); await mount(); await click("Paste a delivery list"); }
const outcome = () => container.querySelector("[data-delivery-outcome]")?.textContent ?? "";

/** What a save that is interrupted, or a row that changes afterwards, may never do. */
const wineCount = (n: number) => [...stock.values()].filter((body) => body.packageId === id(400 + n)).length;

describe("a row that becomes a substitution", () => {
  it("loses the ordered wine when that is said in the entry form with the list closed, and asks for the one that came", async () => {
    await load(invoice); await click("Match row 2 to a wine"); await click("Close action panel"); expect(container.querySelector("[data-delivery-row]")).toBeNull();
    await type("#delivery-planned", "6"); await type("#delivery-arrived", "6"); await type("#delivery-excluded", "0"); await type("#delivery-note", "Another wine came"); expect(find("Save to stock")).toBeDefined();
    await type("#delivery-disposition", "substitution"); await settle();
    expect(find("Save to stock")).toBeUndefined(); expect(text()).toContain("Find the wine that came instead. The numbers of this row are kept."); expect(document.activeElement?.id).toBe("receiving-query");
    // Neither the open page nor a reload brings the ordered wine back.
    await click("Paste a delivery list"); expect(row(2).textContent).not.toContain("Goes in as"); expect(row(2).textContent).toContain("arrived 6"); await reload();
    expect(row(2).textContent).not.toContain("Goes in as"); expect(find("Save to stock")).toBeUndefined(); expect(posts).toEqual([]);
  });
  it("loses it after a reload, with suggestions unavailable", async () => {
    await load(invoice); expect(row(2).textContent).toContain("Goes in as");
    matchStatus = 503; await reload(); expect(row(2).textContent).toContain("Goes in as"); expect(text()).toContain("Suggestions can’t load right now.");
    await click("Something differs in row 2"); await type('[name="disposition"]', "substitution"); await type('[name="note"]', "Another wine came"); await settle();
    expect(row(2).textContent).not.toContain("Goes in as"); expect(row(3).textContent).toContain("Goes in as");
    await tick("Row 2:"); expect(row(2).textContent).toContain("Choose the wine that came."); expect(find("Select the wines to save")!.disabled).toBe(true); expect(posts).toEqual([]);
  });
});

describe("going on after a lost answer", () => {
  const stopAtFirst = async () => { answers = ["lost"]; await load(invoice); await checkAll(); await click("Save 3 wines to stock"); expect(posts).toHaveLength(1); };
  it("asks again before the others when one of them came in some other way meanwhile", async () => {
    await stopAtFirst(); past = [{ packageId: id(401), sourceRef: "INV-7" }, { packageId: id(402), sourceRef: "INV-7" }];
    await click("Send row 2 again, then save the other 2");
    expect(posts).toHaveLength(2); expect(posts[1]).toEqual(posts[0]);
    const check = container.querySelector("[data-delivery-check]")!; expect(check.textContent).toContain("These wines were not sent yet. Past receipts were read again first."); expect(check.querySelectorAll("[data-repeat-invoice]")).toHaveLength(1);
    await click("Save 2 wines to stock"); expect(stock.size).toBe(3);
  });
  it("asks again before the others when past receipts can't be read", async () => {
    await stopAtFirst(); past = null; await click("Send row 2 again, then save the other 2");
    expect(posts).toHaveLength(2); expect(container.querySelector("[data-delivery-check]")!.textContent).toContain("Past receipts can’t be read right now"); expect(outcome()).toContain("1 wine saved to stock.");
  });
  it("asks again before the others when the receipt that came in meanwhile is beyond the newest page", async () => {
    await stopAtFirst(); past = [{ packageId: id(402), sourceRef: "INV-7" }, ...Array.from({ length: 70 }, () => ({ packageId: id(403), sourceRef: "OTHER" }))]; await click("Send row 2 again, then save the other 2");
    expect(posts).toHaveLength(2); expect(container.querySelectorAll("[data-delivery-check] [data-repeat-invoice]")).toHaveLength(1);
  });
  it("does not ask twice about a warning the person already accepted", async () => {
    past = [{ packageId: id(402), sourceRef: "INV-7" }]; await stopAtFirst(); await click("Send row 2 again, then save the other 2"); expect(stock.size).toBe(3);
  });
  it("offers no other rows when the entry form settled the row it stopped at, and its own next save gets no answer", async () => {
    await stopAtFirst(); await click("Retry saved receipt"); expect(stock.size).toBe(1);
    // Row 4 changes and is checked by itself in the form, which is not an agreement to save it.
    await click("Something differs in row 4"); await type('[name="planned"]', "9"); await type('[name="arrived"]', "9"); await type('[name="accepted"]', "9");
    await click("Match row 4 to a wine"); await click("These numbers are right");
    await click("Match row 3 to a wine"); expect(find("Numbers checked")).toBeDefined(); expect(posts).toHaveLength(2); answers = ["lost"]; await click("Save to stock"); expect(posts).toHaveLength(3);
    expect(find("Send row 3 again, then save the other 1")).toBeUndefined(); await click("Send row 3 again"); expect(wineCount(2)).toBe(1); expect(wineCount(3)).toBe(0);
  });
});

describe("a refusal that comes back late", () => {
  it("never opens a row again that another window has sent and recorded meanwhile", async () => {
    let refuse = () => {}; const late = new Promise<Response>((resolve) => { refuse = () => resolve(Response.json({ message: "Check the product, quantity and reference, then try again." }, { status: 400 })); });
    let first = true; vi.mocked(fetch).mockImplementation((url, init) => { if (init?.method !== "POST" || !first || String(url).includes("/match")) return server(url, init); first = false; return late; });
    await load(invoice); await checkAll(); await click("Save 3 wines to stock"); const window1 = { root, container };
    // The second window sends the same receipt. It is recorded, but the answer is lost.
    answers = ["lost"]; await mount(); await click("Paste a delivery list"); await click("Send row 2 again"); expect(stock.size).toBe(1); await act(async () => root.unmount()); container.remove();
    ({ root, container } = window1); refuse(); await settle();
    expect(outcome()).toContain("An earlier try may already be in stock."); expect(outcome()).not.toContain("Nothing was added to stock"); expect(text()).toContain("1 waiting for an answer");
    await reload(); await click("Send row 2 again"); expect(posts[1]).toEqual(posts[0]); expect(wineCount(1)).toBe(1);
  });
});

describe("two windows on the same saved list", () => {
  const checkRow = async () => { await tick("Row 2:"); await click("Check 1 wine before saving"); await click("Save 1 wine to stock"); };
  const use = (name: string) => `Use Example Estate ${name} · 2019 · 750 ml bottle for row 2`;
  /** Window A is told no. Window B still has the same request under way when A opens the row, does `change` and saves. B's request arrives last. */
  async function race(change: () => Promise<void>, late: (typeof answers)[number] = null) {
    let arrive = () => {}, hold = false; const gate = new Promise<void>((resolve) => { arrive = resolve; });
    vi.mocked(fetch).mockImplementation(async (url, init) => { if (init?.method === "POST" && hold && !String(url).includes("/match")) { hold = false; await gate; answers = [late]; } return server(url, init); });
    answers = ["invalid"]; await load(invoice); await checkAll(); await click("Save 3 wines to stock"); const a = { root, container };
    await mount(); await click("Paste a delivery list"); hold = true; await click("Send row 2 again"); expect(hold).toBe(false); const b = { root, container };
    ({ root, container } = a); await click("Look at past receipts for row 2"); await click("Open row 2 for changes"); await change();
    return { b, arrive: async () => { arrive(); await settle(); } };
  }
  const end = async (b: { root: Root; container: HTMLDivElement }) => { await act(async () => b.root.unmount()); b.container.remove(); };
  it.each([
    ["changes nothing", async () => {}],
    ["changes the number", async () => { await click("Something differs in row 2"); for (const field of ["planned", "arrived", "accepted"]) await type(`[data-delivery-row="2"] [name="${field}"]`, "5"); }],
    ["chooses another wine and then the first one again", async () => { await click("Something differs in row 2"); await type('[name="disposition"]', "substitution"); await settle(); await type('[name="disposition"]', "none"); await settle(); await click(use("River Red")); }],
    ["searches for the wine again in the entry form", async () => { await click("Match row 2 to a wine"); await type("#receiving-query", "River"); await type("#receiving-query", "River Red"); await click(use("River Red")); }],
  ] as const)("adds the delivery once when the person %s", async (_what, change) => {
    const { b, arrive } = await race(async () => { await change(); await checkRow(); }); await arrive();
    expect(posts).toHaveLength(3); expect(new Set(posts.map((body) => body.operationKey)).size).toBe(1); expect(stock.size).toBe(1); await end(b);
  });
  it("lets the other window send nothing more once the row was opened here", async () => {
    const { b, arrive } = await race(async () => {}, "never arrived"); await arrive(); const sent = posts.length;
    const a = { root, container }; ({ root, container } = b);
    for (const label of ["Send row 2 again", "Retry saved receipt"]) if (find(label) && !find(label)!.disabled) await click(label);
    expect(posts).toHaveLength(sent); await end(b); ({ root, container } = a);
  });
  it("asks for the wine again after a reload when the other window's answer says it is no longer approved", async () => {
    const { b, arrive } = await race(async () => {}, "not approved"); await arrive(); await end(b);
    await reload(); await tick("Row 2:"); await click("Check 1 wine before saving"); await click("Save 1 wine to stock"); expect(stock.size).toBe(1); expect(posts.at(-1)!.operationKey).not.toBe(posts[0].operationKey);
  });
});

describe("a list that was kept before anyone was asked what its numbers count", () => {
  const COUNT = "The numbers in this list count single";
  const asked = () => [...container.querySelectorAll("label")].some((label) => label.textContent?.trim().startsWith(COUNT));
  /** Takes the answer off the stored list, which is how a list from before the question looks. */
  async function fromBefore() {
    const key = Object.keys(localStorage).find((name) => name.includes(":delivery:v1:"))!, { counted: _counted, ...draft } = JSON.parse(localStorage.getItem(key)!); localStorage.setItem(key, JSON.stringify(draft)); await reload();
  }
  it("saves nothing from the list or the entry form until the person answers, once", async () => {
    await load(invoice); await click("Match row 2 to a wine"); await type("#delivery-planned", "6"); await type("#delivery-arrived", "6"); await type("#delivery-excluded", "0"); await type("#receiving-count", "6"); await click("These numbers are right"); expect(find("Save to stock")!.disabled).toBe(false);
    await fromBefore(); expect(asked()).toBe(true); expect(find("Save to stock")!.disabled).toBe(true); expect(text()).toContain("say what its numbers count");
    await act(async () => find("Save to stock")!.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); await settle();
    for (const box of row(3).querySelectorAll("input")) expect(box.disabled).toBe(true); expect(posts).toEqual([]);
    await tick(COUNT); expect(asked()).toBe(false); await reload(); expect(asked()).toBe(false);
    await click("Save to stock"); await tick("Row 3:"); await click("All arrived as ordered"); await click("Check 1 wine before saving"); await click("Save 1 wine to stock"); expect(posts.map((body) => body.packageId)).toEqual([id(401), id(402)]);
  });
  it("still sends a waiting row again as it was, and asks before the others", async () => {
    answers = ["lost"]; await load(invoice); await checkAll(); await click("Save 3 wines to stock"); await fromBefore(); await click("Send row 2 again");
    expect(posts[1]).toEqual(posts[0]); expect(stock.size).toBe(1); expect(asked()).toBe(true); expect(row(3).querySelector("input")!.disabled).toBe(true);
  });
});

describe("a count that may be cases", () => {
  it("fills nothing in and reminds the person when the description says case", async () => {
    await load("Description,Qty,Invoice\nExample Estate River Red 2019 Case,2,INV-7\nExample Estate Hill White 2019,6,INV-7");
    expect(row(2).textContent).toContain("Count single bottles, not cases."); expect(row(2).textContent).not.toContain("Goes in as");
    expect(row(3).textContent).toContain("Goes in as"); expect(row(3).textContent).not.toContain("not cases");
  });
});

describe("what the browser keeps", () => {
  const copyKey = () => Object.keys(localStorage).find((key) => key.startsWith("terroir:pending-receipt:"));
  it("takes a withdrawn wine off its row, so it has to be chosen again", async () => {
    answers = ["not approved"]; await load(invoice); await checkAll(); await click("Save 3 wines to stock");
    expect(stock.size).toBe(2); expect(row(2).textContent).not.toContain("Goes in as"); await tick("Row 2:"); expect(row(2).textContent).toContain("Choose the wine that came.");
  });
  /** Row 2 is saved from the entry form and refused, and another tab puts the browser's copy back. */
  async function refusedInTheForm() {
    answers = ["not approved"]; await load(invoice); await click("Match row 2 to a wine"); await type("#delivery-planned", "6"); await type("#delivery-arrived", "6"); await type("#delivery-excluded", "0"); await type("#receiving-count", "6"); await click("These numbers are right");
    let copy: [string, string] | null = null; const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (raw, init) => { if (init?.method === "POST" && !copy) copy = [copyKey()!, localStorage.getItem(copyKey()!)!]; return answer(raw, init); });
    await click("Save to stock"); expect(posts).toHaveLength(1); expect(copyKey()).toBeUndefined(); localStorage.setItem(...copy!);
  }
  const expectListOpen = async () => {
    await reload(); expect(copyKey()).toBeUndefined(); expect(container.querySelectorAll("[data-delivery-row]")).toHaveLength(3); expect(find("Clear this list")!.disabled).toBe(false); expect(find("Retry saved receipt")).toBeUndefined();
  };
  it("drops a refused copy that another tab put back for a row saved from the entry form", async () => {
    await refusedInTheForm(); await expectListOpen(); expect(posts).toHaveLength(1); expect(stock.size).toBe(0);
  });
  it("saves another row of the list beside a refused copy that another tab put back", async () => {
    await refusedInTheForm(); if (!container.querySelector("[data-delivery-row]")) await click("Paste a delivery list");
    await tick("Row 3:"); await click("All arrived as ordered"); await click("Check 1 wine before saving"); await click("Save 1 wine to stock");
    expect([...stock.values()].map((body) => body.packageId)).toEqual([id(402)]); await expectListOpen();
  });
  it("asks for a reload and leaves the row alone when another tab got the same refusal for the list first", async () => {
    answers = ["not approved"]; await load(invoice); await checkAll(); const answer = vi.mocked(fetch).getMockImplementation()!, { actorUserId, businessId, venueId } = scope;
    vi.mocked(fetch).mockImplementation(async (raw, init) => { const reply = await answer(raw, init);
      if (init?.method === "POST") localStorage.setItem(`terroir:refused-receipts:${actorUserId}:${businessId}:${venueId}`, JSON.stringify({ version: 1, scope: { actorUserId, businessId, venueId }, keys: [posts[0].operationKey] })); return reply; });
    await click("Save 3 wines to stock"); expect(posts).toHaveLength(1); expect(outcome()).toContain("Reload this page"); expect(outcome()).not.toContain("Nothing was added to stock");
    await expectListOpen(); expect(posts).toHaveLength(1);
  });
  it("clears a copy left behind by a receipt that is already in stock, and saves the next row", async () => {
    answers = ["lost"]; await load(invoice); await checkAll(); await click("Save 3 wines to stock"); const key = copyKey()!, copy = localStorage.getItem(key)!;
    await click("Send row 2 again, then save the other 2"); expect(stock.size).toBe(3); expect(copyKey()).toBeUndefined();
    localStorage.setItem(key, copy); await reload(); expect(copyKey()).toBeUndefined(); expect(find("Clear this list")!.disabled).toBe(false); expect(posts).toHaveLength(4);
  });
  it("holds the list while a copy without a waiting row has not been sent again", async () => {
    answers = ["lost"]; await load(invoice); await checkAll(); await click("Save 3 wines to stock"); const key = copyKey()!, copy = localStorage.getItem(key)!;
    await click("Send row 2 again, then save the other 2"); await click("Clear this list");
    localStorage.setItem(key, copy); await act(async () => root.unmount()); container.remove(); await mount();
    expect(find("Retry saved receipt")).toBeDefined(); await click("Paste a delivery list");
    expect([...container.querySelectorAll("button")].filter((button) => /^(Load the list|Clear this list)$/.test(button.textContent ?? "")).every((button) => button.disabled)).toBe(true);
  });
});
