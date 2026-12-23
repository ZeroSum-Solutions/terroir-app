import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PosWorkspace } from "@/domains/pilot/pos/contract";
import { catalog } from "@/domains/pilot/pos/import.fixtures.test-helper";
import { actorUserId, event, id, link, linkReceipt, observation, observe, receipt, scope, workspace } from "@/domains/pilot/pos/fixtures.test-helper";
import { emptyPosDraft, posKey, readPosRecovery } from "@/domains/pilot/pos/recovery";
import { readableTime } from "../service/service-words";
import { StockWorkspaceLoader } from "../service/stock-workspace";
import { PosPanel } from "./pos-panel";
import { SALES_REFUSED } from "./pos-api";
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) { const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });

type Draft = ReturnType<typeof readPosRecovery>["draft"];
type Sent = { operationKey: string; command: Record<string, unknown> & { kind: string } };
let root: Root, container: HTMLDivElement, sent: Sent[], reads: string[];
beforeEach(() => {
  localStorage.clear(); sent = []; reads = [];
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T17:00:00Z") });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const field = (label: string) => { const node = container.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[aria-label="${label}"]`); if (!node) throw new Error(`Missing ${label}`); return node; };
const button = (text: string) => { const node = [...container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === text); if (!node) throw new Error(`Missing ${text}`); return node; };
const has = (text: string) => container.textContent!.includes(text);
const box = (text: string) => [...container.querySelectorAll("label")].find(l => l.textContent?.includes(text))!.querySelector("input")!;
async function click(text: string) { await act(async () => button(text).click()); }
async function tick(text: string) { await act(async () => box(text).click()); }
async function fill(label: string, value: string) {
  const node = field(label), kind = node instanceof HTMLSelectElement ? HTMLSelectElement : node instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(kind.prototype, "value")!.set!.call(node, value); node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
}
/** What another tab leaves in this browser's storage. */
const otherTab = (draft: Partial<Draft>, journal: unknown = null) => localStorage.setItem(posKey(actorUserId, scope), JSON.stringify({ actorUserId, scope, draft: { ...emptyPosDraft(), ...draft }, journal }));
const stored = () => readPosRecovery(actorUserId, scope);
const sale = (number: string, ml: string): Partial<Draft> => ({ packageId: id(16), sourceEventId: number, quantityMl: ml, occurredAt: "2026-12-20T19:30:00Z" });
const accepted = (request: Sent) => Response.json({ actorUserId, scope, canonicalRequest: JSON.stringify(request), receipt: { ...(request.command.kind === "link" ? linkReceipt : receipt), operationKey: request.operationKey } });
function serve(read: () => Response | Promise<Response> = () => Response.json(workspace), answer: (request: Sent) => Response | Promise<Response> = accepted) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") { reads.push(url); return read(); }
    const request = JSON.parse(String(init.body)) as Sent; sent.push(request); return answer(request);
  }));
}
async function open() { await act(async () => root.render(<PosPanel actorUserId={actorUserId} scope={scope} />)); await click("Sales records"); }
async function confirmSale() { await tick("I checked the till record"); await fill("Type RECORD to confirm", "RECORD"); }
async function confirmMatch() { await tick("I checked this sale and this pour"); await fill("Type LINK to confirm", "LINK"); }

describe("confirming exactly what is on screen", () => {
  it("asks again when another tab's sale takes the place of the one that was checked", async () => {
    otherTab(sale("41", "150")); serve(); await open(); await click("Enter a sale by hand"); await confirmSale();
    otherTab(sale("43", "300"), { request: observe, label: "Till 42", status: "confirmed", receipt });
    await click("Save sales record");
    expect(field("Till record number").value).toBe("43"); expect(field("Type RECORD to confirm").value).toBe(""); expect(box("I checked the till record").checked).toBe(false);
    await click("Save sales record"); expect(sent).toEqual([]);
  });

  it("never sends another tab's record that lands right after this one is written", async () => {
    otherTab(sale("41", "150")); serve(); await open(); await click("Enter a sale by hand"); await confirmSale();
    const theirs = JSON.stringify({ actorUserId, scope, draft: { ...emptyPosDraft(), ...sale("41", "150") }, journal: { request: link, label: "Match", status: "uncertain" } });
    const key = posKey(actorUserId, scope), read = Storage.prototype.getItem; let mine = false, swapped = false;
    vi.spyOn(localStorage, "getItem").mockImplementation(name => {
      const value = read.call(localStorage, name);
      if (name === key && mine && !swapped) { swapped = true; localStorage.setItem(key, theirs); }
      return value;
    });
    const write = Storage.prototype.setItem;
    vi.spyOn(localStorage, "setItem").mockImplementation((name, value) => { write.call(localStorage, name, value); mine ||= name === key && value.includes('"uncertain"'); });
    await click("Save sales record");
    expect(swapped).toBe(true); expect(sent).toEqual([]); expect(stored().journal?.request).toEqual(link);
    expect(has("nothing was sent. Check what is shown now and confirm it again")).toBe(true);
  });

  it("doesn't send when only the other tab's typed details changed", async () => {
    otherTab(sale("41", "150")); serve(); await open(); await click("Enter a sale by hand"); await confirmSale();
    otherTab(sale("43", "300")); await click("Save sales record");
    expect(sent).toEqual([]); expect(stored()).toMatchObject({ draft: sale("43", "300"), journal: null });
    expect(has("nothing was sent. Check what is shown now and confirm it again")).toBe(true);
  });

  it("keeps the sale and the match confirmations apart", async () => {
    otherTab({ ...sale("41", "150"), observationId: observation.id, physicalEventId: event.id }); serve(); await open();
    await click("Enter a sale by hand"); await click("Match a sale to a pour"); await tick("I checked the till record");
    expect(box("I checked this sale and this pour").checked).toBe(false);
    await fill("Type LINK to confirm", "LINK"); expect(button("Match sale to pour").disabled).toBe(true);
  });

  it("asks for the match again after either choice changes", async () => {
    otherTab({ observationId: observation.id, physicalEventId: event.id }); serve(); await open(); await click("Match a sale to a pour"); await confirmMatch();
    expect(button("Match sale to pour").disabled).toBe(false);
    await fill("Pour that matches", ""); await fill("Pour that matches", event.id);
    expect(button("Match sale to pour").disabled).toBe(true);
  });
});

describe("details a closed section would hide", () => {
  it("says which version and source will be saved when they aren't the usual ones", async () => {
    otherTab({ ...sale("41", "150"), sourceRevision: "3", sourceRef: "Bar till" }); serve(); await open(); await click("Enter a sale by hand");
    expect(field("Till record version").closest("details")!.open).toBe(false);
    expect(has("This saves as version 3, from: Bar till.")).toBe(true);
    await confirmSale(); await click("Save sales record"); expect(sent[0].command).toMatchObject({ sourceRevision: "3", sourceRef: "Bar till" });
  });

  it("says what an emptied field is saved as, and nothing when both are left alone", async () => {
    otherTab(sale("41", "150")); serve(); await open(); await click("Enter a sale by hand"); expect(has("This saves as version")).toBe(false);
    await fill("Till record version", ""); expect(has("This saves as version 1, from: Entered by hand.")).toBe(true);
  });

  it("names the time of the sale in the kept result", async () => {
    otherTab({ ...sale("41", "150"), occurredAt: "2026-12-22T15:00:00Z" }); serve(undefined, () => { throw new Error("lost"); });
    await open(); await click("Enter a sale by hand"); await confirmSale(); await click("Save sales record");
    expect(has(`Time of the sale: ${readableTime("2026-12-22T15:00:00Z")}`)).toBe(true); expect(has("Time of the sale: Today,")).toBe(true);
    await act(async () => root.unmount()); root = createRoot(container); vi.setSystemTime(new Date("2026-12-25T17:00:00Z")); await open();
    expect(has("Sales record not confirmed yet")).toBe(true); expect(has("Today,")).toBe(false);
    expect(has(`Time of the sale: ${readableTime("2026-12-22T15:00:00Z")}`)).toBe(true);
  });

  it("says what a version of only spaces is saved as after the form is opened again", async () => {
    otherTab({ ...sale("41", "150"), sourceRevision: "  " }); serve(); await open(); await click("Enter a sale by hand");
    expect(has("This saves as version 1, from: Entered by hand.")).toBe(true);
  });
});

describe("keeping typed sales details", () => {
  it("shows both versions when two tabs edit the same sale, and replaces neither until one is chosen", async () => {
    for (const choice of ["Keep the details here", "Use the details from the other tab"]) {
      localStorage.clear(); serve(); await open(); await click("Enter a sale by hand");
      otherTab({ sourceEventId: "52", quantityMl: "150" }); await fill("Wine and bottle size", id(16));
      expect(stored().draft).toMatchObject({ sourceEventId: "52", quantityMl: "150", packageId: null });
      expect(field("Wine and bottle size").value).toBe(id(16)); expect(button("Save sales record").disabled).toBe(true);
      expect(has("Till record number: empty here, 52 in the other tab")).toBe(true);
      await click(choice);
      expect(stored().draft).toMatchObject(choice === "Keep the details here" ? { sourceEventId: "", packageId: id(16) } : { sourceEventId: "52", packageId: null });
      expect(field("Till record number").value).toBe(stored().draft.sourceEventId); expect(has("in the other tab")).toBe(false);
      await act(async () => root.unmount()); root = createRoot(container);
    }
  });

  it("retries the change that couldn't be saved, not the older value", async () => {
    otherTab(sale("41", "150")); serve(); await open(); await click("Enter a sale by hand");
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await fill("ml sold", "250"); expect(field("ml sold").value).toBe("250"); expect(button("Save sales record").disabled).toBe(true);
    const leaving = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(leaving); expect(leaving.defaultPrevented).toBe(true);
    await click("Try saving sales edits again"); expect(field("ml sold").value).toBe("250"); expect(stored().draft.quantityMl).toBe("150");
    full.mockRestore(); await click("Try saving sales edits again");
    expect(stored().draft.quantityMl).toBe("250"); expect(has("couldn’t save your last change")).toBe(false);
    await confirmSale(); await click("Save sales record"); expect(sent[0].command).toMatchObject({ sourceEventId: "41", quantityMl: 250 });
  });

  it("can let go of a change this device keeps refusing, and shows what is saved", async () => {
    otherTab(sale("41", "150")); serve(); await open(); await click("Enter a sale by hand");
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await fill("ml sold", "250"); const read = vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("unreadable"); });
    await click("Use what is saved"); expect(field("ml sold").value).toBe("250"); expect(has("couldn’t save your last change")).toBe(true);
    read.mockRestore(); await click("Use what is saved");
    expect(field("ml sold").value).toBe("150"); expect(has("couldn’t save your last change")).toBe(false);
    expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true }))).toBe(true); expect(sent).toEqual([]); full.mockRestore();
  });

  it("keeps a newer sale when the last saved result is put away, and empties one that was saved", async () => {
    const saved = { request: observe, label: "Till 17", status: "confirmed", receipt };
    otherTab({}, saved); serve(); await open(); await click("Enter a sale by hand");
    await fill("Till record number", "18"); await fill("ml sold", "225"); await click("Enter another sales record");
    expect(stored()).toMatchObject({ journal: null, draft: { sourceEventId: "18", quantityMl: "225" } }); expect(field("ml sold").value).toBe("225");
    await act(async () => root.unmount()); root = createRoot(container);
    if (observe.command.kind !== "observe") throw new Error("expected a sale");
    const { packageId, sourceEventId, sourceRevision, quantityMl, financialStatus, occurredAt, sourceRef } = observe.command;
    otherTab({ packageId, sourceEventId, sourceRevision, quantityMl: String(quantityMl), financialStatus, occurredAt, sourceRef, observationId: id(71) }, saved); await open(); await click("Enter another sales record");
    expect(stored()).toMatchObject({ journal: null, draft: { sourceEventId: "", quantityMl: "", observationId: id(71) } });
  });
});

describe("after a send", () => {
  it("can be used again when stock refreshes before the answer arrives, and sends the same record", async () => {
    const stock = { actorUserId, scope, context: { businessName: "Business", venueName: "Venue" }, bottles: [], lots: [] };
    const waiting: ((response: Response) => void)[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { sent.push(JSON.parse(String(init.body))); return new Promise<Response>(done => { waiting.push(done); }); }
      return Response.json(url.startsWith("/api/pilot/stock") ? stock : workspace);
    }));
    otherTab(sale("41", "150"));
    await act(async () => root.render(<StockWorkspaceLoader preserveOnRefresh>{(_data, refresh) => <><button onClick={refresh}>Count recorded</button><PosPanel actorUserId={actorUserId} scope={scope} /></>}</StockWorkspaceLoader>));
    await click("Sales records"); await click("Enter a sale by hand"); await confirmSale(); await click("Save sales record");
    expect(button("Check and send the sales record again").disabled).toBe(true);
    await click("Count recorded"); await act(async () => waiting[0](accepted(sent[0])));
    expect(stored().journal?.status).toBe("uncertain"); expect(button("Check and send the sales record again").disabled).toBe(false);
    await click("Check and send the sales record again"); await act(async () => waiting[1](accepted(sent[1])));
    expect(sent[1]).toEqual(sent[0]); expect(has("Sales record saved")).toBe(true);
  });

  it("reads the lists again after a refused match and says what may have changed", async () => {
    let undone = false;
    otherTab({ observationId: observation.id, physicalEventId: event.id });
    serve(() => Response.json({ ...workspace, events: [{ ...event, undone }] }), () => { undone = true; return Response.json({ code: "pos_rejected" }, { status: 409 }); });
    await open(); await click("Match a sale to a pour"); await confirmMatch(); const before = reads.length; await click("Match sale to pour");
    expect(reads.length).toBe(before + 1); expect(has("Sales record refused")).toBe(true); expect(has("matched now, the pour may be undone or given away, or the sale may have another version")).toBe(true);
    await click("Clear the refused sales record");
    expect([...(field("Pour that matches") as HTMLSelectElement).options].map(o => o.textContent)).toEqual(["Choose a pour", expect.stringContaining("Saved choice needs checking")]);
  });

  it.each(["rejected", "confirmed"] as const)("reads the lists again when another tab already settled the same match: %s", async status => {
    const pending = { request: link, label: "Match", status: "uncertain" };
    otherTab({}, pending); serve(); await open(); const before = reads.length;
    otherTab({}, { ...pending, status, ...(status === "confirmed" ? { receipt: linkReceipt } : {}) });
    await click("Check and send the sales record again");
    expect(sent).toEqual([]); expect(reads.length).toBe(before + 1); expect(has("changed in another tab")).toBe(true);
    expect(has(status === "rejected" ? "Sales record refused" : "Sales record saved")).toBe(true);
  });

  it("reads the lists again when a settled result turns up once the device can be read", async () => {
    localStorage.setItem(posKey(actorUserId, scope), "corrupt"); serve(); await open(); const before = reads.length;
    otherTab({}, { request: link, label: "Match", status: "rejected" }); await click("Try saving sales edits again");
    expect(reads.length).toBe(before + 1); expect(has("Sales record refused")).toBe(true); expect(has("can’t save your sales edits")).toBe(false);
  });

  it("says the device couldn't clear a result, not that another tab changed it", async () => {
    otherTab({}, { request: observe, label: "Till 42", status: "confirmed", receipt }); serve(); await open();
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await click("Enter another sales record");
    expect(has("couldn’t clear the saved result")).toBe(true); expect(has("another tab")).toBe(false);
    full.mockRestore(); await click("Enter another sales record"); expect(stored().journal).toBeNull();
  });

  it("names a saved match by the match, and a saved sale by the sale", async () => {
    otherTab({}, { request: link, label: "Match", status: "confirmed", receipt: { ...linkReceipt, linkId: "00000000-0000-4000-8000-000087654321" } }); serve(); await open();
    expect(has("Saved as 654321")).toBe(true);
    await act(async () => root.unmount()); root = createRoot(container);
    otherTab({}, { request: observe, label: "Sale", status: "confirmed", receipt: { ...receipt, observationId: "00000000-0000-4000-8000-000012345678" } }); await open();
    expect(has("Saved as 345678")).toBe(true);
  });

  it("keeps an unparsed test file on screen while the lists load again, even when that fails", async () => {
    let fail = false; const testing = { ...workspace, testFiles: true };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { fail = true; return accepted(JSON.parse(String(init.body))); }
      if (url.includes("/mappings")) return Response.json({ error: "unused" }, { status: 503 });
      if (url.includes("/import")) return Response.json(catalog);
      return fail ? Response.json({}, { status: 503 }) : Response.json(testing);
    }));
    otherTab(sale("41", "150")); await open(); await click("Import sales evidence");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    const source = field("Synthetic CSV content"); await fill("Synthetic CSV content", "twenty rows, not parsed yet");
    await click("Enter a sale by hand"); await confirmSale(); await click("Save sales record");
    expect(field("Synthetic CSV content")).toBe(source); expect(source.value).toBe("twenty rows, not parsed yet");
    expect(has("Sales record saved")).toBe(true); expect(has("The list below is from before the last change")).toBe(true);
    fail = false; await click("Try loading sales records again");
    expect(field("Synthetic CSV content")).toBe(source); expect(has("The list below is from before")).toBe(false);
  });
});

describe("saying only what is known", () => {
  it("doesn't judge the pours before a sale is chosen", async () => {
    serve(() => Response.json({ ...workspace, events: [] })); await open(); await click("Match a sale to a pour");
    expect(has("No unmatched pour")).toBe(false); await fill("Sale not matched yet", observation.id); expect(has("No unmatched pour")).toBe(true);
  });

  it("explains an older pour that was undone on these dates", async () => {
    const period = { from: "2026-11-07T17:00:00.000Z", to: "2026-12-22T17:00:00.000Z", latest: true, shortened: false };
    const body: PosWorkspace = { ...workspace, observations: [], events: [{ ...event, undone: true }], period };
    serve(() => Response.json(body)); await open();
    expect(has("or is a pour that was undone on them")).toBe(true); expect(has("It is here because it was undone on them")).toBe(true);
  });

  it("reaches older sales when the latest dates hold too many to show", async () => {
    let busy = true; serve(() => busy ? Response.json({}, { status: 413 }) : Response.json(workspace)); await open();
    expect(button("Show sales up to this day").disabled).toBe(true);
    await fill("Show sales up to the end of this day", "2026-12-22"); expect(button("Show sales up to this day").disabled).toBe(true);
    await fill("Show sales up to the end of this day", "2026-11-30"); busy = false; await click("Show sales up to this day");
    expect(new URL(reads.at(-1)!, "http://local").searchParams.get("until")).toBe(new Date(2026, 11, 1).toISOString());
    expect(has(observation.sourceEventId)).toBe(true);
  });

  it("doesn't claim a matched pour is here only because it was undone", async () => {
    const period = { from: "2026-11-07T17:00:00.000Z", to: "2026-12-22T17:00:00.000Z", latest: true, shortened: false };
    const late = { ...observation, occurredAt: "2026-12-20T12:00:00Z" }, matched = { id: id(74), observationId: observation.id, physicalEventId: event.id, linkedAt: "2026-12-20T13:00:00Z" };
    serve(() => Response.json({ ...workspace, observations: [late], events: [{ ...event, undone: true }], links: [matched], period })); await open();
    expect(has("its sale is on them or it was undone on them")).toBe(true);
  });
});

describe("coming back to the tab when there are too many records", () => {
  const tooMany = () => Response.json({ message: "too many", actorUserId, scope }, { status: 413 });
  const back = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
  const reachable = (label: string) => !field(label).closest("[hidden],[inert]");

  it("keeps the end date in reach, and opens the dates chosen there", async () => {
    let busy = true; serve(() => busy ? tooMany() : Response.json(workspace)); await open(); await back(); await back();
    expect(reachable("Show sales up to the end of this day")).toBe(true); expect(has("Retry feature access")).toBe(false);
    await fill("Show sales up to the end of this day", "2026-11-30"); busy = false; await click("Show sales up to this day");
    expect(has(observation.sourceEventId)).toBe(true); expect(has("more records than this screen can load")).toBe(false);
  });

  it("marks lists already on screen as old and locks new sends", async () => {
    let busy = false; otherTab(sale("41", "150")); serve(() => busy ? tooMany() : Response.json(workspace)); await open(); await click("Enter a sale by hand");
    busy = true; await back();
    expect(reachable("Show sales up to the end of this day")).toBe(true); expect(has("The list below is from before the last change")).toBe(true); expect(field("ml sold").disabled).toBe(true);
    busy = false; await click("Try loading sales records again");
    expect(field("ml sold").disabled).toBe(false); expect(field("ml sold").value).toBe("150"); expect(has("more records than this screen can load")).toBe(false);
  });

  it("stays closed when the answer doesn't say this person was allowed", async () => {
    let answer = () => Response.json(workspace); serve(() => answer()); await open();
    answer = () => Response.json({}, { status: 413 }); await back(); expect(button("Retry feature access")).toBeTruthy(); expect(reachable("Show sales and pours")).toBe(false);
    answer = () => Response.json({ actorUserId: id(99), scope }, { status: 413 }); await back(); expect(has(SALES_REFUSED)).toBe(true); expect(has(observation.sourceEventId)).toBe(false);
    answer = () => Response.json(workspace); await back(); await click("Sales records"); expect(has(observation.sourceEventId)).toBe(true);
  });
});
