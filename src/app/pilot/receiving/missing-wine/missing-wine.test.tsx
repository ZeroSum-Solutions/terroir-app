import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../receive-access-api", async (original) => ({ ...await original<typeof import("../receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("../cost-api", async (original) => ({ ...await original<typeof import("../cost-api")>(), loadCostPermission: async () => false }));
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) { const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, onLayoutAnimationComplete: _complete, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { frame: { postRender: () => {} }, motion: { button: element("button"), section: element("section"), span: element("span") } }; });
import { id } from "@/domains/custody/fixtures.test-helper";
import { addWinesRequestSchema } from "@/domains/setup/onboarding-contract";
import { lookupApprovedProduct } from "@/domains/pilot/receiving/lookup";
import { matchDeliveryRows } from "@/domains/pilot/receiving/match-rows";
import { receiptSubmissionSchema, reviewedPackageSchema } from "@/domains/pilot/receiving/review-draft";
import type { ApprovedCatalogRow } from "@/domains/pilot/receiving/types";
import { ReceivingClient } from "../receiving-client";

const OWN = { actorUserId: id(90), businessId: id(1), venueId: id(2), businessName: "Business", venueName: "Venue", role: "staff" };
const scope = OWN;
const wine = (n: number, producerName: string, wineName: string, vintageYear = 2019): ApprovedCatalogRow => ({ approvalId: id(300 + n), businessId: scope.businessId, venueId: scope.venueId, packageId: id(400 + n), packageKind: "bottle", volumeMl: 750,
  releaseId: id(500 + n), vintageKind: "year", vintageYear, wineId: id(600 + n), wineName, producerId: id(700 + n), producerName, countryCode: null });
type AddBody = ReturnType<typeof addWinesRequestSchema.parse>;
type Answer = "lost" | "unsaved" | "denied" | "never" | null;
let root: Root, container: HTMLDivElement, catalog: ApprovedCatalogRow[], owner: boolean, statusCode: number, statusReads: number, adds: AddBody[], addAnswers: Answer[], receipts: ReturnType<typeof receiptSubmissionSchema.parse>[], others: string[], lookupDown: boolean, held: (() => void) | null, onAdd: (() => void) | null, holdLookup: boolean, person: string;

const plain = (row: unknown) => reviewedPackageSchema.strip().parse(row);
/** The server as this screen sees it. Adding a wine only ever lists it, once per identity; stock comes from receipts alone. */
async function server(raw: string | URL | Request, init?: RequestInit): Promise<Response> {
  const scope = { ...OWN, actorUserId: person }, url = String(raw), body = init?.body ? JSON.parse(String(init.body)) : null, port = { catalog: { listApproved: async () => catalog } };
  if (url === "/api/pilot/setup") {
    statusReads += 1; if (statusCode !== 200) return Response.json({ message: "Setup is unavailable right now." }, { status: statusCode });
    return Response.json({ version: 1, accountId: scope.actorUserId, actor: "active", otherAccess: !owner, owned: owner ? [{ businessId: scope.businessId, businessName: "Business", venues: [] }] : [] });
  }
  if (url === "/api/pilot/setup/wines") {
    const request = addWinesRequestSchema.parse(body); adds.push(request); onAdd?.(); const answer = addAnswers.shift();
    if (answer === "unsaved") throw new Error("Never arrived");
    if (answer === "denied") return Response.json({ code: "SETUP_NOT_OWNER", message: "Only the restaurant's owner can do this." }, { status: 403 });
    const [line] = request.wines, same = (row: ApprovedCatalogRow) => row.producerName === line.producer && row.wineName === line.wine && row.vintageYear === (line.vintageYear ?? null) && row.vintageKind === line.vintageKind && row.volumeMl === line.volumeMl;
    const known = catalog.find(same);
    if (!known) catalog = [...catalog, { ...wine(50 + catalog.length, line.producer, line.wine), vintageKind: line.vintageKind, vintageYear: line.vintageYear ?? null, volumeMl: line.volumeMl }];
    const row = catalog.find(same)!;
    if (answer === "lost") throw new Error("No answer");
    if (answer === "never") await new Promise<void>((resolve) => { held = resolve; });
    return Response.json({ version: 1, kind: "add_wines", businessId: request.businessId, venueId: request.venueId, replayed: false, added: known ? 0 : 1, alreadyListed: known ? 1 : 0, listedAgain: 0,
      wines: [{ line: 1, producer: line.producer, wine: line.wine, vintageKind: line.vintageKind, vintageYear: line.vintageYear ?? null, volumeMl: line.volumeMl, packageId: row.packageId, approvalId: row.approvalId, outcome: known ? "already_listed" : "added" }] });
  }
  if (url.includes("/receiving/match")) {
    const matches = await matchDeliveryRows({ scope, rows: body.rows }, port);
    return Response.json({ scope, matches: matches.map((match) => ({ ...match, suggestions: match.suggestions.map((item) => ({ ...item, candidate: plain(item.candidate) })) })) });
  }
  if (url.includes("/receiving/lookup")) {
    if (lookupDown) return Response.json({ message: "Pilot data is temporarily unavailable." }, { status: 503 });
    if (holdLookup) { holdLookup = false; await new Promise<void>((resolve) => { held = resolve; }); }
    const text = new URL(url, "http://localhost").searchParams.get("q")!, result = await lookupApprovedProduct({ scope, text } as never, port);
    return Response.json({ scope, result: result.kind === "exact" ? { ...result, candidate: plain(result.candidate) } : result.kind === "ambiguous" ? { ...result, candidates: result.candidates.slice(0, 25).map(plain), truncated: result.candidates.length > 25, totalCandidates: result.candidates.length } : result });
  }
  if (url.includes("/receiving/history")) return Response.json({ scope: { actorUserId: scope.actorUserId, businessId: scope.businessId, venueId: scope.venueId }, permissions: { canReceive: true, canCorrect: true, canReplace: true }, rows: [] });
  if (init?.method === "POST" && url.startsWith("/api/pilot/receiving?")) {
    const submission = receiptSubmissionSchema.parse(body); receipts.push(submission);
    return Response.json({ scope, status: "committed", canonicalSubmission: JSON.stringify(submission), receipt: { operationKey: submission.operationKey, receiptId: id(1000 + receipts.length), committedAt: "2026-12-22T00:00:00Z" }, balance: null });
  }
  if (init?.method === "POST") others.push(url);
  return Response.json({ scope });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear();
  catalog = [wine(1, "Example Estate", "River Red")]; owner = true; statusCode = 200; statusReads = 0; adds = []; addAnswers = []; receipts = []; others = []; lookupDown = false; held = null; onAdd = null; holdLookup = false; person = scope.actorUserId;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(server));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const text = () => container.textContent ?? "";
const find = (wanted: string) => { const label = wanted.replace(SEARCH, ""); return [...container.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.getAttribute("aria-label") ?? element.textContent)?.trim() === label && (label === wanted || !element.closest("[data-delivery-row]"))); };
async function settle() { for (let turn = 0; turn < 6; turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); }
async function click(label: string) { const target = find(label); if (!target) throw new Error(`Missing ${label}`); if (target.disabled) throw new Error(`Disabled ${label}`); await act(async () => target.click()); await settle(); }
async function put(element: HTMLElement | null | undefined, value: string) {
  if (!element) throw new Error("Missing field"); const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement : element instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(prototype.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
}
const field = (name: string) => [...container.querySelectorAll("[data-missing-wine] label")].find((label) => label.textContent?.startsWith(name))?.querySelector("input");
/** The four fields of the one open form, in order. */
const typed = () => ["Producer", "Wine", "Vintage", "Bottle size"].map((name) => field(name)?.value);
const fill = async (vintage: string, size: string) => { await put(field("Vintage"), vintage); await put(field("Bottle size"), size); };
const SEARCH = "search: ";
/** The same button in the search above the list, where the list has one too. */
const inSearch = (label: string) => `${SEARCH}${label}`;
async function tick(label: string) { const box = [...container.querySelectorAll("label")].find((element) => element.textContent?.trim().startsWith(label))!.querySelector<HTMLInputElement>("input")!; await act(async () => box.click()); }
async function mount() { container = document.createElement("div"); document.body.append(container); root = createRoot(container); await act(async () => root.render(<ReceivingClient initialScope={scope} />)); await settle(); }
async function remount() { await act(async () => root.unmount()); container.remove(); await mount(); }
const list = "Producer,Wine,Vintage,Size,Qty,Invoice\nExample Estate,River Red,2019,750 ml,6,INV-7\nOther House,Unknown Wine,2015,750 ml,4,INV-7";
async function load(value = list) { await mount(); await click("Paste a delivery list"); await put(container.querySelector("textarea"), value); await click("Load the list"); }
const row = (n: number) => container.querySelector(`[data-delivery-row="${n}"]`)!;
const ADD = "Add this wine for row 3";
/** Row 3 came one short, and the person already said so. */
async function count() {
  await click("Something differs in row 3");
  for (const [name, value] of [["arrived", "3"], ["accepted", "2"], ["excluded", "1"], ["disposition", "damage"], ["note", "One broken"]]) await put(row(3).querySelector<HTMLElement>(`[name="${name}"]`), value);
}
const COUNTED = "Ordered 4 · arrived 3 · accepted 2 · turned away 1 · INV-7";
const storedRows = () => Object.keys(localStorage).map((key) => `${key}=${localStorage.getItem(key)}`).sort().join("\n");
async function search(words: string) { await put(container.querySelector<HTMLElement>("#receiving-query"), words); await click("Find wine"); }

describe("an owner and a wine that is not on the list", () => {
  it("adds it from the row and keeps every number, with only the names filled in, and puts nothing in stock", async () => {
    await load(); await count(); await click(ADD);
    expect(field("Producer")!.value).toBe("Other House"); expect(field("Wine")!.value).toBe("Unknown Wine"); expect(field("Vintage")!.value).toBe(""); expect(field("Bottle size")!.value).toBe("");
    await click("Add to the wine list"); expect(text()).toContain("Give the vintage"); expect(adds).toEqual([]);
    await put(field("Vintage"), "2015"); await click("Add to the wine list"); expect(text()).toContain("Give the bottle size"); expect(adds).toEqual([]);
    await put(field("Bottle size"), "750 ml"); await click("Add to the wine list");
    expect(adds).toHaveLength(1); expect(adds[0]).toMatchObject({ businessId: scope.businessId, venueId: scope.venueId, wines: [{ producer: "Other House", wine: "Unknown Wine", vintageKind: "year", vintageYear: 2015, volumeMl: 750 }] });
    expect(row(3).textContent).toContain("Goes in as Other House Unknown Wine · 2015 · 750 ml bottle"); expect(row(3).textContent).toContain(COUNTED); expect(row(3).textContent).toContain("One broken");
    expect(document.activeElement).toBe(row(3).querySelector("[data-row-wine]")); expect(text()).toContain("chosen for row 3. Nothing is in stock yet.");
    expect(receipts).toEqual([]); expect(others).toEqual([]); expect(text()).toContain("0 saved"); expect(sessionStorage.length).toBe(0);
    await tick("Row 3:"); await click("Check 1 wine before saving"); expect(receipts).toEqual([]); await click("Save 1 wine to stock");
    expect(receipts).toHaveLength(1); expect(receipts[0]).toMatchObject({ approvalId: catalog[1].approvalId, packageCount: 2, sourceRef: "INV-7" });
  });
  it("chooses the wine that is already listed, and sends no add", async () => {
    await load("Wine,Qty,Invoice\nExample Estate River Red 2019 750 ml,6,INV-7\nHouse pour number nine,4,INV-7"); await click(ADD);
    expect(field("Producer")!.value).toBe(""); expect(field("Wine")!.value).toBe("");
    for (const [name, value] of [["Producer", "Example Estate"], ["Wine", "River Red"], ["Vintage", "2019"], ["Bottle size", "75cl"]]) await put(field(name), value);
    await click("Add to the wine list"); expect(adds).toEqual([]); expect(catalog).toHaveLength(1); expect(row(3).textContent).toContain("Goes in as Example Estate River Red"); expect(row(3).textContent).toContain("Ordered 4"); expect(sessionStorage.length).toBe(0);
  });
  it("chooses the listed wine when someone else listed it just before the add arrived", async () => {
    onAdd = () => { catalog = [...catalog, wine(2, "Other House", "Unknown Wine", 2015)]; };
    await load(); await count(); await click(ADD); await fill("2015", "750"); await click("Add to the wine list");
    expect(adds).toHaveLength(1); expect(catalog).toHaveLength(2); expect(row(3).textContent).toContain("Goes in as Other House Unknown Wine · 2015"); expect(row(3).textContent).toContain(COUNTED);
  });
  it("finds the wine after a lost answer that was saved, and lists it once", async () => {
    addAnswers = ["lost"]; await load(); await count(); await click(ADD); await put(field("Vintage"), "2015"); await put(field("Bottle size"), "750"); await click("Add to the wine list");
    expect(row(3).textContent).toContain("Your delivery numbers are unchanged."); expect(row(3).textContent).not.toContain("Goes in as");
    await click("Add to the wine list"); expect(adds).toHaveLength(1); expect(catalog).toHaveLength(2); expect(row(3).textContent).toContain("Goes in as Other House"); expect(row(3).textContent).toContain(COUNTED); expect(sessionStorage.length).toBe(0);
  });
  it("sends the same request again when the first one never arrived", async () => {
    addAnswers = ["unsaved"]; await load(); await count(); await click(ADD); await fill("2015", "750"); await click("Add to the wine list"); expect(catalog).toHaveLength(1);
    await click("Add to the wine list"); expect(adds).toHaveLength(2); expect(adds[1]).toEqual(adds[0]); expect(catalog).toHaveLength(2); expect(row(3).textContent).toContain("Goes in as Other House"); expect(row(3).textContent).toContain(COUNTED);
  });
  it("brings the typing back and finds the wine when the page went away before the answer", async () => {
    addAnswers = ["never"]; await load(); await count(); await click(ADD); await put(field("Vintage"), "NV"); await put(field("Bottle size"), "1.5 L"); await click("Add to the wine list"); expect(adds).toHaveLength(1);
    await remount(); held!(); await settle(); await click("Paste a delivery list");
    expect(field("Producer")!.value).toBe("Other House"); expect(field("Vintage")!.value).toBe("NV"); expect(field("Bottle size")!.value).toBe("1.5 L"); expect(row(3).textContent).not.toContain("Goes in as");
    await click("Add to the wine list"); expect(adds).toHaveLength(1); expect(row(3).textContent).toContain("Goes in as Other House Unknown Wine · non-vintage · 1500 ml bottle"); expect(row(3).textContent).toContain(COUNTED);
  });
  it("changes nothing in the delivery when the server says no", async () => {
    addAnswers = ["denied"]; await load(); await count(); await click(ADD); await put(field("Vintage"), "2015"); await put(field("Bottle size"), "750"); const before = storedRows(), lookups = vi.mocked(fetch).mock.calls.length;
    await click("Add to the wine list"); expect(text()).toContain("Only the restaurant's owner can do this."); expect(storedRows()).toBe(before); expect(find("Copy details for an owner, row 3")).toBeDefined(); expect(vi.mocked(fetch).mock.calls.length).toBe(lookups + 2);
    expect(field("Vintage")!.value).toBe("2015"); expect(row(3).textContent).toContain(COUNTED); expect(row(3).textContent).not.toContain("Goes in as");
  });
  it("says the wine is listed when it can't be looked up, and chooses it later without adding it again", async () => {
    await load(); await count(); await click(ADD); await put(field("Vintage"), "unknown"); await put(field("Bottle size"), "750"); onAdd = () => { lookupDown = true; }; await click("Add to the wine list");
    expect(row(3).textContent).toContain("is on the wine list at Venue"); expect(row(3).textContent).toContain("couldn’t be looked up yet"); expect(row(3).textContent).toContain(COUNTED);
    lookupDown = false; await click("Choose it for this delivery"); expect(adds).toHaveLength(1); expect(row(3).textContent).toContain("Goes in as Other House Unknown Wine · vintage not given");
  });
  it("leaves the row alone when another wine was chosen while the answer was on its way", async () => {
    addAnswers = ["never"]; await load("Producer,Wine,Vintage,Size,Qty,Invoice\nExample Estate,River Red,2021,750 ml,6,INV-7"); await click("Add this wine for row 2"); await put(field("Vintage"), "2021"); await put(field("Bottle size"), "750"); await click("Add to the wine list");
    await click("Use Example Estate River Red · 2019 · 750 ml bottle for row 2"); const before = storedRows(); held!(); await settle();
    expect(row(2).textContent).toContain("Goes in as Example Estate River Red · 2019"); expect(storedRows()).toBe(before); expect(text()).toContain("Example Estate River Red is on the wine list now, but it was not chosen for row 2, because row 2 changed first.");
  });
  it("leaves the row alone when its wine was searched under other words while the answer was on its way", async () => {
    addAnswers = ["never"]; await load(); await count(); await click(ADD); await fill("2015", "750"); await click("Add to the wine list"); expect(adds).toHaveLength(1);
    await click("Match row 3 to a wine"); await put(container.querySelector<HTMLElement>("#receiving-query"), "Third House Another Wine"); const before = storedRows(); held!(); await settle();
    expect(row(3).textContent).not.toContain("Goes in as"); expect(storedRows()).toBe(before); expect(container.querySelector<HTMLInputElement>("#receiving-query")!.value).toBe("Third House Another Wine");
    expect(text()).toContain("Other House Unknown Wine is on the wine list now, but it was not chosen for row 3, because row 3 changed first.");
  });
  it("does not fill in the ordered wine when another one came instead", async () => {
    await load(); await click("Something differs in row 3"); await put(row(3).querySelector<HTMLElement>('[name="disposition"]'), "substitution"); await settle(); await click(ADD);
    expect(field("Producer")!.value).toBe(""); expect(row(3).textContent).toContain("Type the wine that came");
  });
  it("asks who the owner is once for the whole list, and not at all when nothing is missing", async () => {
    await load(`${list}\nThird House,Another Wine,2016,750 ml,2,INV-7`); expect(statusReads).toBe(1); expect(find("Add this wine for row 4")).toBeDefined(); expect(find("Add this wine for row 2")).toBeUndefined();
    await remount(); statusReads = 0; await search("Example Estate River Red 2019 750 ml"); expect(statusReads).toBe(0);
  });
  it("adds it from a single search and keeps the count and the invoice number", async () => {
    await mount(); await search("Example Estate River Red 2019 750 ml"); await put(container.querySelector<HTMLElement>("#receiving-count"), "6"); await put(container.querySelector<HTMLElement>("#receiving-source"), "INV-9");
    await search("Other House Unknown"); expect(text()).toContain("No wine in this venue’s catalog matches that search"); await click("Add this wine");
    expect(field("Producer")!.value).toBe("");
    for (const [name, value] of [["Producer", "Other House"], ["Wine", "Unknown Wine"], ["Vintage", "2015"], ["Bottle size", "750"]]) await put(field(name), value);
    await click("Add to the wine list"); expect(adds).toHaveLength(1); expect(receipts).toEqual([]); expect(container.querySelector("[data-missing-wine]")).toBeNull();
    expect(container.querySelector("[data-pilot-receiving-notice]")!.textContent).toContain("Nothing is in stock yet."); expect(container.querySelector("[data-pilot-receiving-confirm]")).not.toBeNull();
    expect(container.querySelector<HTMLInputElement>("#receiving-count")!.value).toBe("6"); expect(container.querySelector<HTMLInputElement>("#receiving-source")!.value).toBe("INV-9"); expect(text()).toContain("Other House");
  });
  it("keeps the numbers of a list row that is matched by hand in the search", async () => {
    await load(); await count(); await click("Match row 3 to a wine"); await click("Find wine");
    const step = container.querySelector<HTMLElement>("[data-missing-wine]")!; await act(async () => step.querySelector("button")!.click()); expect(field("Producer")!.value).toBe("Other House");
    await put(field("Vintage"), "2015"); await put(field("Bottle size"), "750"); await act(async () => step.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()); await settle();
    expect(row(3).textContent).toContain("Goes in as Other House"); expect(row(3).textContent).toContain(COUNTED); expect(container.querySelector<HTMLInputElement>("#receiving-count")!.value).toBe("2"); expect(receipts).toEqual([]);
  });
  it("keeps every control at a 44px or larger touch target", async () => {
    await load(); await click(ADD);
    for (const control of container.querySelectorAll<HTMLElement>("[data-missing-wine] button, [data-missing-wine] input")) expect(control.className).toMatch(/min-h-1[12]\b/);
  });
});

describe("a row that changes while its add is on its way", () => {
  const NOT_CHOSEN = "Other House Unknown Wine is on the wine list now, but it was not chosen for row 3, because row 3 changed first.";
  const submit = () => row(3).querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const send = async () => { addAnswers = ["never"]; await load(); await count(); await click(ADD); await fill("2015", "750"); await click("Add to the wine list"); expect(adds).toHaveLength(1); };
  const research = async (words: string) => { await click("Match row 3 to a wine"); await put(container.querySelector<HTMLElement>("#receiving-query"), words); await settle(); };
  it("takes no second add after a search edit, says once what became of the first, and offers its wine", async () => {
    await send(); await research("Third House Another Wine");
    expect(submit().textContent).toBe("Adding…"); expect(submit().disabled).toBe(true); expect(find("Close adding for row 3")!.disabled).toBe(true);
    held!(); await settle(); expect(adds).toHaveLength(1); expect(text().split("but it was not chosen")).toHaveLength(2); expect(text()).toContain(NOT_CHOSEN);
    expect(sessionStorage.length).toBe(0); expect(row(3).textContent).not.toContain("Goes in as");
    await click("Choose it for this delivery"); expect(adds).toHaveLength(1); expect(row(3).textContent).toContain("Goes in as Other House Unknown Wine · 2015"); expect(row(3).textContent).toContain(COUNTED);
  });
  it("takes no second add when the row became a substitution and then not", async () => {
    await send(); const say = async (what: string) => { await put(row(3).querySelector<HTMLElement>('[name="disposition"]'), what); await settle(); };
    await say("substitution"); await say("damage"); expect(submit().disabled).toBe(true);
    held!(); await settle(); expect(adds).toHaveLength(1); expect(text()).toContain(NOT_CHOSEN); expect(sessionStorage.length).toBe(0); expect(submit().disabled).toBe(false);
  });
  it("takes no second add from the search above for the same row", async () => {
    await load(); await click(ADD); await fill("2015", "750"); holdLookup = true; await click("Add to the wine list");
    await click("Match row 3 to a wine"); await click("Find wine"); expect(find(inSearch(ADD))!.disabled).toBe(true);
    held!(); await settle(); expect(adds).toHaveLength(1); expect(row(3).textContent).toContain("Goes in as Other House");
  });
  it("takes no second add when the single search was changed and changed back", async () => {
    await mount(); await search("Other House Unknown"); await click("Add this wine"); await put(field("Producer"), "Other House"); await put(field("Wine"), "Unknown Wine"); await fill("2015", "750"); holdLookup = true; await click("Add to the wine list");
    await put(container.querySelector<HTMLElement>("#receiving-query"), "Example"); await search("Other House Unknown");
    expect(find("Adding…")!.disabled).toBe(true); held!(); await settle(); expect(adds).toEqual([]); expect(find("Add this wine")!.disabled).toBe(false);
  });
  it("sends one add when the form is sent twice at once", async () => {
    await load(); await click(ADD); await fill("2015", "750"); const form = row(3).querySelector("form")!;
    await act(async () => { for (let n = 0; n < 2; n += 1) form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle(); expect(adds).toHaveLength(1);
  });
  it("keeps the typing for a newer search when an earlier add is answered", async () => {
    addAnswers = ["never"]; await mount(); await search("Other House Unknown"); await click("Add this wine"); await put(field("Producer"), "Other House"); await put(field("Wine"), "Unknown Wine"); await fill("2015", "750"); await click("Add to the wine list");
    await search("Third House Another"); await click("Add this wine"); await put(field("Producer"), "Third House"); held!(); await settle();
    await remount(); await click("Find wine"); expect(typed()[0]).toBe("Third House");
  });
  it("still says what became of the wine when no row is open any more", async () => {
    await load("Producer,Wine,Vintage,Size,Qty,Invoice\nOther House,Unknown Wine,2015,750 ml,4,INV-7"); await click("Add this wine for row 2"); await fill("2015", "750"); addAnswers = ["never"]; await click("Add to the wine list");
    await click("Match row 2 to a wine"); await search("Example Estate River Red 2019 750 ml"); await tick("Row 2:"); await click("All arrived as ordered"); await click("Check 1 wine before saving"); await click("Save 1 wine to stock"); expect(receipts).toHaveLength(1); expect(row(2).textContent).toContain("Saved to stock");
    held!(); await settle(); expect(text()).toContain("Other House Unknown Wine is on the wine list now, but it was not chosen for row 2, because row 2 changed first.");
  });
  it.each([["accepted", "1"], ["sourceRef", "INV-8"]])("does not choose the wine after the row's %s changed", async (name, value) => {
    await send(); await put(row(3).querySelector<HTMLElement>(`[name="${name}"]`), value); await settle(); const before = storedRows(); held!(); await settle();
    expect(storedRows()).toBe(before); expect(row(3).textContent).not.toContain("Goes in as"); expect(text()).toContain(NOT_CHOSEN);
  });
});

describe("a row that becomes a substitution", () => {
  const substitute = async () => { await put(row(3).querySelector<HTMLElement>('[name="disposition"]'), "substitution"); await settle(); };
  it("starts the open form again without the ordered wine, also after a reload", async () => {
    await load(); await click("Something differs in row 3"); await click(ADD); await fill("2015", "750"); await substitute();
    if (find(ADD)) await click(ADD);
    expect(typed()).toEqual(["", "", "", ""]); expect(row(3).textContent).toContain("Type the wine that came");
    await remount(); await click("Paste a delivery list"); if (find(ADD)) await click(ADD); expect(typed()).toEqual(["", "", "", ""]);
  });
  it("never gets the ordered wine from an add that was on its way", async () => {
    addAnswers = ["never"]; await load(); await click("Something differs in row 3"); await click(ADD); await fill("2015", "750"); await click("Add to the wine list"); expect(adds).toHaveLength(1);
    await substitute(); const before = storedRows(); held!(); await settle();
    expect(row(3).textContent).not.toContain("Goes in as"); expect(storedRows()).toBe(before); expect(text()).toContain("Other House Unknown Wine is on the wine list now, but it was not chosen for row 3, because row 3 changed first.");
    await click(ADD); expect(typed()).toEqual(["", "", "", ""]);
  });
  it("sends no add when the row changed while the wine list was being checked", async () => {
    await load(); await click("Something differs in row 3"); await click(ADD); await fill("2015", "750"); holdLookup = true; await click("Add to the wine list");
    await substitute(); held!(); await settle(); expect(adds).toEqual([]); expect(row(3).textContent).not.toContain("Goes in as"); expect(text()).toContain("Other House Unknown Wine was not added to the wine list, because row 3 changed first.");
  });
  it("never gets the ordered wine from an add that was sent from the search", async () => {
    addAnswers = ["never"]; await load(); await click("Something differs in row 3"); await click("Match row 3 to a wine"); await click("Find wine"); await click(inSearch("Add this wine for row 3"));
    await fill("2015", "750"); await click("Add to the wine list"); expect(adds).toHaveLength(1); await substitute(); held!(); await settle();
    expect(row(3).textContent).not.toContain("Goes in as"); expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull(); expect(text()).toContain("Other House Unknown Wine is on the wine list now, but it was not chosen for row 3, because row 3 changed or this page was checked again.");
  });
});

describe("a wine the list already has under another spelling", () => {
  const accented = "Producer,Wine,Qty,Invoice\nExample Estate,River Red,6,INV-7\nChateau Example,\"River, Red\",4,INV-7";
  it("chooses the listed wine instead of listing it a second time", async () => {
    catalog = [wine(1, "Château Example", "River Red")]; await load(accented); await click(ADD); expect(typed().slice(0, 2)).toEqual(["Chateau Example", "River, Red"]);
    await fill("2019", "750"); await click("Add to the wine list"); expect(adds).toEqual([]); expect(catalog).toHaveLength(1); expect(row(3).textContent).toContain("Goes in as Château Example River Red · 2019");
  });
  it("adds nothing when the list has it twice already", async () => {
    catalog = [wine(1, "Château Example", "River Red"), wine(2, "Chateau Example", "River Red")]; await load(accented); await click(ADD); await fill("2019", "750"); await click("Add to the wine list");
    expect(adds).toEqual([]); expect(row(3).textContent).toContain("has this wine twice"); expect(row(3).textContent).not.toContain("Goes in as");
  });
  it("neither adds nor chooses when the search can't tell two different names apart", async () => {
    catalog = [{ ...wine(1, "Κτήμα", "Άλφα") }]; await load(); await click(ADD); await put(field("Producer"), "Οίκος"); await put(field("Wine"), "Βήτα"); await fill("2019", "750"); await click("Add to the wine list");
    expect(adds).toEqual([]); expect(row(3).textContent).toContain("can’t tell the two apart"); expect(row(3).textContent).not.toContain("Goes in as");
  });
  it("adds nothing when a very long name has more look-alikes than one answer shows", async () => {
    const producer = "Estate ".repeat(20).trim(), name = "Parcel ".repeat(20).trim(); catalog = Array.from({ length: 26 }, (_, n) => wine(n, producer, `${name} ${n}`, 2015));
    await load(); await count(); await click(ADD); await put(field("Producer"), producer); await put(field("Wine"), name); await fill("2015", "750"); await click("Add to the wine list");
    expect(adds).toEqual([]); expect(row(3).textContent).toContain("Nothing was added."); expect(row(3).textContent).toContain("Use a shorter name."); expect(row(3).textContent).toContain(COUNTED);
  });
  it("adds nothing while the wine list can't be checked", async () => {
    await load(); await count(); await click(ADD); await fill("2015", "750"); lookupDown = true; await click("Add to the wine list");
    expect(adds).toEqual([]); expect(row(3).textContent).toContain("couldn’t be checked"); expect(row(3).textContent).toContain(COUNTED); expect(typed()[2]).toBe("2015");
    lookupDown = false; await click("Add to the wine list"); expect(adds).toHaveLength(1); expect(row(3).textContent).toContain("Goes in as Other House");
  });
});

describe("a row searched under its own words", () => {
  const split = "Producer,Wine,Vintage,Size,Qty,Invoice\nHill Farm,Red,2019,750 ml,6,INV-7";
  const look = async (words?: string) => { await click("Match row 2 to a wine"); if (words) await put(container.querySelector<HTMLElement>("#receiving-query"), words); await click("Find wine"); };
  it("asks before it takes a wine whose producer ends elsewhere, and keeps it on offer", async () => {
    catalog = [wine(1, "Hill", "Farm Red")]; await load(split); const before = storedRows(); expect(row(2).textContent).not.toContain("Goes in as"); await look();
    expect(row(2).textContent).not.toContain("Goes in as"); expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull(); expect(text()).toContain("Is this the wine?"); expect(storedRows()).not.toContain("approvalId"); expect(before).not.toContain("approvalId");
    await click("Choose this wine"); expect(row(2).textContent).toContain("Goes in as Hill Farm Red · 2019");
  });
  it("takes the wine at once when the producer and the name agree, also with a year in the wine column", async () => {
    catalog = [wine(1, "Hill Farm", "Red")]; await load("Producer,Wine,Qty,Invoice\nHILL FARM,Red 2019 750 ml,6,INV-7"); await look(); expect(row(2).textContent).toContain("Goes in as Hill Farm Red"); expect(text()).not.toContain("Is this the wine?"); expect(container.querySelector("[data-pilot-receiving-confirm]")).not.toBeNull();
  });
  it("takes the wine at once for other words the person typed", async () => {
    catalog = [wine(1, "Hill", "Farm Red"), wine(2, "Third House", "Another")]; await load(split); await look("Third House Another 2019 750 ml"); expect(row(2).textContent).toContain("Goes in as Third House Another");
  });
});

describe("the missing-wine step of the single search", () => {
  it("goes away with the search when an edit in the list empties the entry form", async () => {
    await load(); await click("Something differs in row 3"); await click("Match row 3 to a wine"); await click("Find wine"); expect(find(inSearch("Add this wine for row 3"))).toBeDefined();
    await put(row(3).querySelector<HTMLElement>('[name="arrived"]'), "3"); await settle();
    expect(container.querySelector<HTMLInputElement>("#receiving-query")!.value).toBe(""); expect(text()).not.toContain("No wine in this venue’s catalog matches"); expect(container.querySelectorAll("[data-missing-wine]")).toHaveLength(1);
  });
  it("goes away when a list is loaded after a search that found nothing", async () => {
    await mount(); await search("Other House Unknown"); expect(find("Add this wine")).toBeDefined(); await click("Paste a delivery list"); await put(container.querySelector("textarea"), list); await click("Load the list");
    expect(text()).not.toContain("No wine in this venue’s catalog matches"); expect(find("Add this wine")).toBeUndefined(); expect(find(ADD)).toBeDefined();
  });
  it("never starts one row from what was typed for another with the same words", async () => {
    await load("Wine,Qty,Invoice\nHouse Red,6,INV-7\nHouse Red,4,INV-7");
    await click("Match row 2 to a wine"); await click("Find wine"); await click(inSearch("Add this wine for row 2")); await put(field("Producer"), "House"); await put(field("Wine"), "Cuvee A"); await fill("2019", "750");
    await click("Match row 3 to a wine"); await click("Find wine"); if (find(inSearch(ADD))) await click(inSearch(ADD)); expect(typed()).toEqual(["", "", "", ""]);
  });
  it("forgets the typing when the owner closes the form, or goes on to another search", async () => {
    const open = async () => { await search("House Red"); if (find("Add this wine")) await click("Add this wine"); };
    await mount(); await open(); await put(field("Producer"), "House"); await fill("2019", "750"); await click("Close adding"); await click("Add this wine"); expect(typed()).toEqual(["", "", "", ""]);
    await put(field("Producer"), "House"); await search("Example Estate River Red 2019 750 ml"); await open(); expect(typed()).toEqual(["", "", "", ""]);
  });
  it("says what became of the wine when the search was changed before the answer", async () => {
    addAnswers = ["never"]; await mount(); await search("Other House Unknown"); await click("Add this wine"); await put(field("Producer"), "Other House"); await put(field("Wine"), "Unknown Wine"); await fill("2015", "750"); await click("Add to the wine list");
    expect(find("Close adding")!.disabled).toBe(true);
    await put(container.querySelector<HTMLElement>("#receiving-query"), "Example"); held!(); await settle();
    expect(container.querySelector("[data-pilot-receiving-notice]")!.textContent).toContain("Other House Unknown Wine is on the wine list now, but it was not chosen, because the search changed or this page was checked again."); expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
  });
});

describe("a return to the tab while an add from the search is on its way", () => {
  const returned = async () => { await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); }); await settle(); };
  const send = async (words = "Unknown Wine") => { await click("Add this wine"); await put(field("Producer"), "Other House"); await put(field("Wine"), words); await fill("2015", "750"); await click("Add to the wine list"); };
  const notice = () => container.querySelector("[data-pilot-receiving-notice]")?.textContent ?? "";
  const kept = (account: string) => Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)!).filter((name) => name.includes(account));
  it("tells the next person nothing about it, and keeps none of the typing", async () => {
    addAnswers = ["never"]; await mount(); await search("Other House Unknown"); await send(); expect(adds).toHaveLength(1); expect(kept(scope.actorUserId)).not.toEqual([]);
    person = id(91); await returned(); expect(container.querySelector("#receiving-query")).not.toBeNull(); expect(kept(scope.actorUserId)).toEqual([]);
    held!(); await settle(); expect(notice()).toBe(""); expect(text()).not.toContain("Unknown Wine"); expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
  });
  it("tells the next person nothing about a wine that was still being checked, and sends no add", async () => {
    await mount(); await search("Other House Unknown"); holdLookup = true; await send(); person = id(91); await returned();
    held!(); await settle(); expect(adds).toEqual([]); expect(notice()).toBe(""); expect(text()).not.toContain("Unknown Wine");
  });
  it("tells the same person, without saying that the search changed", async () => {
    addAnswers = ["never"]; await mount(); await search("Other House Unknown"); await send(); await returned(); held!(); await settle();
    expect(notice()).toContain("Other House Unknown Wine is on the wine list now, but it was not chosen, because the search changed or this page was checked again.");
    expect(typed()[2]).toBe("2015"); await click("Add to the wine list"); expect(adds).toHaveLength(1); expect(text()).toContain("Nothing is in stock yet.");
  });
  it("keeps the request key of a newer add when an earlier answer comes late", async () => {
    addAnswers = ["never", "unsaved"]; await mount(); await search("Other House Unknown"); await send(); const answerFirst = held!;
    await search("Third House Another"); onAdd = () => { answerFirst(); }; await send("Another Wine"); expect(adds).toHaveLength(2);
    await click("Add to the wine list"); expect(adds).toHaveLength(3); expect(adds[2]).toEqual(adds[1]); expect(catalog).toHaveLength(3);
  });
});

it("leaves the wine blank when only a description with its year and size names it", async () => {
  await load("Producer,Description,Qty,Invoice\nExample Estate,River Red 2019 750 ml,6,INV-7\nOther House,Unknown Wine 2015 750 ml,4,INV-7"); await click(ADD);
  expect(typed()).toEqual(["Other House", "", "", ""]); expect(row(3).textContent).toContain("Type the wine’s name from the label");
});

it("forgets the typing on a sign-out, and keeps it on a return to the tab", async () => {
  await load(); await click(ADD); await fill("2015", "750"); expect(sessionStorage.length).toBeGreaterThan(0);
  await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); }); await settle(); expect(sessionStorage.length).toBeGreaterThan(0);
  await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); }); await settle(); expect(sessionStorage.length).toBe(0);
});

describe("someone who is not an owner", () => {
  beforeEach(() => { owner = false; });
  it("never sees the form, gets the words for an owner, and can save the other rows", async () => {
    const writeText = vi.fn(async (_note: string) => {}); vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
    await load(); expect(row(3).textContent).toContain("Other House Unknown Wine 2015 750 ml isn’t on the wine list at Venue. An owner must add it"); expect(find(ADD)).toBeUndefined(); expect(field("Producer")).toBeUndefined();
    await click("Copy details for an owner, row 3"); expect(writeText.mock.calls[0][0]).toContain("Wine: Other House Unknown Wine 2015 750 ml"); expect(writeText.mock.calls[0][0]).toContain("Ordered: 4"); expect(row(3).textContent).toContain("Copied. Nothing was sent");
    await tick("Select every row"); await click("All arrived as ordered"); await click("Check 1 wine before saving"); await click("Save 1 wine to stock");
    expect(receipts).toHaveLength(1); expect(row(3).textContent).toContain("Ordered 4 · arrived 4 · accepted 4"); expect(text()).toContain("1 saved · 0 none accepted · 0 waiting for an answer · 1 not saved yet"); expect(adds).toEqual([]); expect(others).toEqual([]);
  });
  it("still says that the words were copied while the row's search is typed", async () => {
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText: async () => {} } } }));
    await load(); await click("Copy details for an owner, row 3"); await click("Match row 3 to a wine"); await put(container.querySelector<HTMLElement>("#receiving-query"), "Third House"); await settle(); expect(row(3).textContent).toContain("Copied. Nothing was sent");
  });
  it("shows the words to copy by hand when the browser can't, and finds the wine once an owner added it", async () => {
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: undefined } }));
    await load(); await count(); await click("Copy details for an owner, row 3"); expect(row(3).textContent).toContain("Select the words below"); expect(row(3).textContent).toContain("Delivery row: 3");
    catalog = [...catalog, wine(2, "Other House", "Unknown Wine", 2015)]; await click("Look again for row 3"); expect(row(3).textContent).toContain("Goes in as Other House Unknown Wine"); expect(row(3).textContent).toContain(COUNTED);
  });
  it("shows which wine is missing after a single search", async () => { await mount(); await search("Other House Unknown"); expect(text()).toContain("Other House Unknown isn’t on the wine list at Venue."); expect(text()).not.toContain("This row stays here"); expect(find("Add this wine")).toBeUndefined(); expect(find("Copy details for an owner")).toBeDefined(); });
});

it("shows no form while ownership can't be read, and asks again on request", async () => {
  statusCode = 503; await load(); expect(row(3).textContent).toContain("We can’t tell yet whether you can add this wine."); expect(find(ADD)).toBeUndefined();
  statusCode = 200; await click("Check again"); expect(find(ADD)).toBeDefined();
});
