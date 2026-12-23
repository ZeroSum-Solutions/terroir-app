import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { actorUserId, id, link, observation, observe, receipt, linkReceipt, scope, workspace } from "@/domains/pilot/pos/fixtures.test-helper";
import { posImportKey, readPosImportRecovery } from "@/domains/pilot/pos/import-recovery";
import { v2RecoveryKey } from "@/domains/pilot/pos/import-v2-recovery";
import { importReceipt, importRequest } from "@/domains/pilot/pos/import.fixtures.test-helper";
import { canonicalPosImportRequest } from "@/domains/pilot/pos/import-contract";
import { posImportSha256 } from "@/domains/pilot/pos/import-csv";
import { canonicalMappingRequest } from "@/domains/pilot/pos/mapping-contract";
import { mappingCatalog, mappingReceipt, mappingRequest } from "@/domains/pilot/pos/mapping.fixtures.test-helper";
import { catalog } from "@/domains/pilot/pos/import.fixtures.test-helper";
import { emptyMappingDraft, mappingRecoveryKey } from "@/domains/pilot/pos/mapping-recovery";
import { emptyPosDraft, posKey, readPosRecovery, savePosRecovery } from "@/domains/pilot/pos/recovery";
import { PosPanel } from "./pos-panel";
import { keptTestFiles, PosTestFiles } from "./pos-test-files";
vi.mock("motion/react", () => { const element = (tag: string) => function MockMotion(props: Record<string, unknown>) { const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props; return createElement(tag, dom, children as ReactNode); }; return { motion: { button: element("button"), section: element("section"), span: element("span") } }; });

const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = "America/New_York"; });
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
let root: Root, container: HTMLDivElement, reads: string[], sent: { operationKey: string; command: Record<string, unknown> }[];
beforeEach(() => {
  localStorage.clear(); reads = []; sent = [];
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T17:00:00Z") });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const field = (label: string) => { const node = container.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`); if (!node) throw new Error(`Missing ${label}`); return node; };
const button = (text: string) => { const node = [...container.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === text); if (!node) throw new Error(`Missing ${text}`); return node; };
const has = (text: string) => container.textContent!.includes(text);
async function click(text: string) { await act(async () => button(text).click()); }
async function fill(label: string, value: string) {
  const node = field(label), select = node instanceof HTMLSelectElement;
  await act(async () => { Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(node, value); node.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true })); });
}
async function tick(text: string) { await act(async () => [...container.querySelectorAll("label")].find(l => l.textContent?.includes(text))!.querySelector("input")!.click()); }
function serve(read: (url: string) => Response) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") { reads.push(url); return read(url); }
    const request = JSON.parse(String(init.body)); sent.push(request);
    return Response.json({ actorUserId, scope, canonicalRequest: JSON.stringify(request), receipt: { ...(request.command.kind === "link" ? linkReceipt : receipt), operationKey: request.operationKey } });
  }));
}
async function open(body: object = workspace) { serve(() => Response.json(body)); await act(async () => root.render(<PosPanel actorUserId={actorUserId} scope={scope} />)); await click("Sales records"); }
async function saleForm() {
  await open(); await click("Enter a sale by hand");
  await fill("Wine and bottle size", workspace.packages[0].packageId); await fill("Till record number", "Till-9"); await fill("ml sold", "150");
}
async function save(word = "RECORD") { await tick("I checked the till record"); await fill("Type RECORD to confirm", word); await click("Save sales record"); }

describe("entering a sale in plain words", () => {
  it("sends the chosen local time as the right instant either side of a clock change, with the usual details filled in", async () => {
    for (const [local, instant] of [["2026-10-31T19:30", "2026-10-31T23:30:00.000Z"], ["2026-11-01T19:30", "2026-11-02T00:30:00.000Z"]]) {
      await saleForm();
      expect(field("When it happened").getAttribute("type")).toBe("datetime-local");
      expect([field("Till record version").value, field("Where it came from").value]).toEqual(["1", "Entered by hand"]);
      expect(field("Till record version").closest("details")!.textContent).toContain("More details");
      await fill("When it happened", local); await save("record");
      expect(sent.at(-1)!.command).toEqual({ ...observe.command, sourceEventId: "Till-9", occurredAt: instant, sourceRef: "Entered by hand" });
      await act(async () => root.unmount()); root = createRoot(container); localStorage.clear();
    }
  });

  it("refuses a time that hasn't happened next to the field, and says which other field is wrong", async () => {
    await saleForm(); await fill("When it happened", "2026-12-22T12:01");
    const time = field("When it happened");
    expect(time.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(time.getAttribute("aria-describedby")!)!.textContent).toContain("hasn’t happened yet");
    await save(); expect(sent).toEqual([]); expect(document.activeElement).toBe(time);
    await fill("When it happened", "2026-12-22T11:59"); expect(time.getAttribute("aria-invalid")).toBeNull();
    await fill("ml sold", "1.5"); await fill("Till record number", " ");
    await save(); expect(sent).toEqual([]);
    expect(document.activeElement).toBe(field("Till record number"));
    expect(has("Enter the number on the till record.")).toBe(true); expect(has("Enter a whole number of ml from 1 to 30,000.")).toBe(true);
    expect([...container.querySelectorAll('[aria-invalid="true"]')].map(node => node.getAttribute("aria-label"))).toEqual(["Till record number", "ml sold"]);
  });

  it("lets the version be cleared and retyped, and opens More details for a problem inside it", async () => {
    await saleForm(); await fill("When it happened", "2026-12-20T19:30");
    await fill("Till record version", ""); expect(field("Till record version").value).toBe("");
    await fill("Where it came from", "bad\u0001source");
    const details = field("Where it came from").closest("details")!; details.open = false;
    await save(); expect(sent).toEqual([]); expect(details.open).toBe(true); expect(document.activeElement).toBe(field("Where it came from"));
    await fill("Where it came from", "Bar till"); await fill("Till record version", "2"); await fill("Type of record", "void"); await save();
    expect(sent[0].command).toMatchObject({ sourceRevision: "2", sourceRef: "Bar till", financialStatus: "void" });
    expect(has("· Void · 150 ml")).toBe(true);
  });

  it("restores an older draft with its own time zone and sends the same instant without rewriting it", async () => {
    const draft = { ...emptyPosDraft(), packageId: workspace.packages[0].packageId, sourceEventId: "Till-9", sourceRevision: "3", quantityMl: "150", sourceRef: "Kept source", occurredAt: "2026-10-11T19:30:00+01:00" };
    savePosRecovery({ actorUserId, scope, draft, journal: null });
    const before = localStorage.getItem(posKey(actorUserId, scope));
    await open(); await click("Enter a sale by hand");
    expect([field("When it happened").value, field("Till record version").value, field("Where it came from").value]).toEqual(["2026-10-11T14:30", "3", "Kept source"]);
    expect(localStorage.getItem(posKey(actorUserId, scope))).toBe(before);
    await save(); expect(sent[0].command).toMatchObject({ occurredAt: "2026-10-11T19:30:00+01:00", sourceRevision: "3", sourceRef: "Kept source" });
  });

  it("still needs the tick, the full word and a person's click, and accepts either case for a match", async () => {
    await saleForm(); await fill("When it happened", "2026-12-20T19:30");
    await fill("Type RECORD to confirm", "record"); expect(button("Save sales record").disabled).toBe(true);
    await tick("I checked the till record"); expect(button("Save sales record").disabled).toBe(false);
    await fill("Type RECORD to confirm", "recor"); expect(button("Save sales record").disabled).toBe(true);
    const word = field("Type RECORD to confirm");
    expect([word.getAttribute("autocapitalize"), word.getAttribute("autocorrect"), word.getAttribute("spellcheck")]).toEqual(["characters", "off", "false"]);
    expect(sent).toEqual([]);
    expect([...field("Type of record").querySelectorAll("option")].map(o => o.textContent)).toEqual(["Sale", "Void", "Refund"]);
    await click("Match a sale to a pour"); await fill("Sale not matched yet", observation.id); await fill("Pour that matches", workspace.events[0].id);
    await tick("I checked this sale and this pour"); await fill("Type LINK to confirm", "link"); await click("Match sale to pour");
    expect(sent.map(request => request.command)).toEqual([link.command]);
  });
});

describe("a till record that is already saved", () => {
  async function refuse() { serve(() => Response.json(workspace)); const reply = fetch; vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (init?.method !== "POST") return reply(url, init); sent.push(JSON.parse(String(init.body))); return Response.json({ code: "pos_rejected" }, { status: 409 }); })); }
  async function enter(number: string) {
    await refuse(); await act(async () => root.render(<PosPanel actorUserId={actorUserId} scope={scope} />)); await click("Sales records"); await click("Enter a sale by hand");
    await fill("Wine and bottle size", workspace.packages[0].packageId); await fill("Till record number", number); await fill("ml sold", "150"); await fill("When it happened", "2026-12-20T19:30");
  }
  it("is named while its number is typed, and shown first when a repeat is refused", async () => {
    await enter("Register-sale-42");
    expect(has("This till record is already saved:Producer · Wine · 2021 · 750 ml · Sale · 150 ml")).toBe(true); expect(has("Don’t enter the same sale again.")).toBe(true);
    await save(); expect(sent).toHaveLength(1);
    const outcome = [...container.querySelectorAll("h4")].find(h => h.textContent === "Sales record refused")!.parentElement!.textContent!;
    expect(outcome).toContain("This till record is already saved: Producer · Wine · 2021 · 750 ml · Sale · 150 ml"); expect(outcome).toContain("version 1");
    expect(outcome).toContain("If it is the same sale, clear this and do not enter it again. Only use a new version for a later void, refund or correction. If it is a different sale with the same number, add the date to the number, for example 42 22-Dec-2026.");
    expect(outcome.indexOf("same sale")).toBeLessThan(outcome.indexOf("new version"));
  });
  it("is not called a repeat right after it is saved", async () => {
    await saleForm(); await fill("Till record number", "Register-sale-42"); await fill("When it happened", "2026-12-20T19:30"); expect(has("This till record is already saved")).toBe(true);
    await save(); expect(has("Sales record saved")).toBe(true); await click("Enter a sale by hand"); expect(field("Till record number").value).toBe("Register-sale-42"); expect(has("This till record is already saved")).toBe(false);
  });
  it("says what to do when a till starts its numbers again, by the number and under More details", async () => {
    const different = "If it is a different sale with the same number, add the date to the number, for example 42 22-Dec-2026.";
    await enter("Till-9"); expect(container.textContent!.split(different)).toHaveLength(2); expect(field("Till record version").closest("details")!.textContent).toContain(different);
    await fill("Till record number", "Register-sale-42"); expect(container.textContent!.split(different)).toHaveLength(3);
    await fill("Till record number", "Register-sale-42 20-Dec-2026"); expect(has("This till record is already saved")).toBe(false);
  });
  it("is named after it is matched to a pour, whatever version it has", async () => {
    await open({ ...workspace, observations: [{ ...observation, sourceRevision: "2" }] });
    await click("Match a sale to a pour"); await fill("Sale not matched yet", observation.id); await fill("Pour that matches", workspace.events[0].id);
    await tick("I checked this sale and this pour"); await fill("Type LINK to confirm", "link"); await click("Match sale to pour"); expect(has("Sales record saved")).toBe(true);
    await click("Enter a sale by hand"); await fill("Till record number", "Register-sale-42");
    expect(has("This till record is already saved:")).toBe(true); expect(has("version 2")).toBe(true);
  });
  it("is named again as soon as the form no longer holds the sale just saved", async () => {
    await saleForm(); await fill("Till record number", "Register-sale-42"); await fill("When it happened", "2026-12-20T19:30"); await save(); await click("Enter a sale by hand");
    expect(has("This till record is already saved")).toBe(false);
    await fill("ml sold", "175"); expect(has("This till record is already saved:")).toBe(true);
    await fill("ml sold", "150"); expect(has("This till record is already saved")).toBe(false);
    await fill("Till record version", "2"); expect(has("This till record is already saved:")).toBe(true);
  });
  it("may be on other dates when it isn't on screen", async () => {
    await enter("Till-9"); expect(has("This till record is already saved")).toBe(false); await save();
    expect(has("This till record may already be saved, perhaps on dates not shown below. If it is the same sale, clear this and do not enter it again.")).toBe(true);
    expect(has("is saved once")).toBe(false);
  });
});

describe("the time of a sale", () => {
  const side = "Before or after the clocks went back?";
  it("asks which one when the clocks went back, and keeps the answer while the minutes change", async () => {
    await saleForm(); expect(field("When it happened").getAttribute("max")).toBe("9999-12-31T23:59");
    await fill("When it happened", "2026-11-01T01:30"); expect(field("When it happened").value).toBe("2026-11-01T01:30"); expect(field(side).value).toBe("");
    await save(); expect(sent).toEqual([]); expect(document.activeElement).toBe(field(side)); expect(has("Say if this was before or after")).toBe(true);
    await fill(side, "after"); expect(readPosRecovery(actorUserId, scope).draft.occurredAt).toBe("2026-11-01T06:30:00.000Z");
    await fill("When it happened", "2026-11-01T01:45"); expect(field(side).value).toBe("after");
    await fill(side, "before"); await fill(side, "after"); await save();
    expect(sent[0].command).toMatchObject({ occurredAt: "2026-11-01T06:45:00.000Z" });
  });
  it("sends the first of the two when that is chosen, and asks nothing at any other time", async () => {
    await saleForm(); await fill("When it happened", "2026-11-01T01:30"); await fill(side, "before"); await save();
    expect(sent[0].command).toMatchObject({ occurredAt: "2026-11-01T05:30:00.000Z" });
    await act(async () => root.unmount()); root = createRoot(container); localStorage.clear();
    await saleForm(); await fill("When it happened", "2026-11-01T02:00"); expect(container.querySelector(`[aria-label="${side}"]`)).toBeNull();
  });
  it("says a time the clocks skipped never happened, and does not move it", async () => {
    await saleForm(); await fill("When it happened", "2026-03-08T02:30");
    expect(field("When it happened").value).toBe("2026-03-08T02:30"); expect(has("so it never happened")).toBe(true);
    await save(); expect(sent).toEqual([]); expect(document.activeElement).toBe(field("When it happened"));
    await fill("When it happened", "2026-03-08T03:30"); expect(has("so it never happened")).toBe(false);
  });
  it("asks for an unsettled time again when the device's time zone changes, and sends nothing until then", async () => {
    await saleForm(); await fill("When it happened", "2026-11-01T01:30"); expect(readPosRecovery(actorUserId, scope).draft.occurredAt).toBe("2026-11-01T01:30[America/New_York]");
    await act(async () => root.unmount()); root = createRoot(container);
    try {
      process.env.TZ = "Europe/London";
      await open(); await click("Enter a sale by hand");
      expect(field("When it happened").value).toBe(""); expect(has("time zone changed before this time was settled")).toBe(true); expect(container.querySelector(`[aria-label="${side}"]`)).toBeNull();
      await save(); expect(sent).toEqual([]); expect(document.activeElement).toBe(field("When it happened"));
      await fill("When it happened", "2026-11-01T01:30"); expect(has("time zone changed")).toBe(false); await save();
      expect(sent[0].command).toMatchObject({ occurredAt: "2026-11-01T01:30:00.000Z" });
    } finally { process.env.TZ = "America/New_York"; }
  });
  it("sends an older draft's time in a form the server takes, and stops one that isn't a real date", async () => {
    for (const [kept, instant] of [["2026-10-11T19:30+01:00", "2026-10-11T18:30:00.000Z"], ["2026-10-11T19:30:00.1234567Z", "2026-10-11T19:30:00.123Z"], ["2026-10-11T19:30:00.123456Z", "2026-10-11T19:30:00.123456Z"], ["2026-02-30T12:00:00Z", null]] as const) {
      sent.length = 0;
      savePosRecovery({ actorUserId, scope, draft: { ...emptyPosDraft(), packageId: workspace.packages[0].packageId, sourceEventId: "Till-9", quantityMl: "150", occurredAt: kept }, journal: null });
      await open(); await click("Enter a sale by hand"); await save();
      if (instant) expect(sent[0].command, kept).toMatchObject({ occurredAt: instant });
      else { expect(sent).toEqual([]); expect(field("When it happened").getAttribute("aria-invalid")).toBe("true"); expect(document.activeElement).toBe(field("When it happened")); }
      await act(async () => root.unmount()); root = createRoot(container); localStorage.clear();
    }
  });
});

describe("dates shown", () => {
  const latest = { ...workspace, period: { from: "2026-11-07T17:00:00.000Z", to: "2026-12-22T17:00:00.000Z", latest: true, shortened: false } };
  const older = { ...workspace, observations: [{ ...observation, id: id(80), sourceEventId: "Old-sale" }], events: [], period: { from: "2026-09-24T05:00:00.000Z", to: "2026-11-08T05:00:00.000Z", latest: false, shortened: true } };
  const until = "&until=2026-11-08T05%3A00%3A00.000Z";
  async function openPeriods(answer?: (url: string) => Response | undefined) { serve(url => answer?.(url) ?? Response.json(url.includes("until=") ? older : { ...latest, observations: [], events: [] })); await act(async () => root.render(<PosPanel actorUserId={actorUserId} scope={scope} />)); await click("Sales records"); }

  it("says which dates are shown, reads older ones on request and comes back", async () => {
    await openPeriods(); expect(has("Showing sales and pours since")).toBe(true); expect(has("recorded on these dates")).toBe(true); expect(has("at this venue yet")).toBe(false);
    await click("Show older sales"); expect(reads.at(-1)).toContain(until); expect(has("overlap these by 12 hours")).toBe(true);
    expect(has("Old-sale")).toBe(true); expect(has("Showing sales and pours from")).toBe(true); expect(has("fewer days are shown")).toBe(true);
    await click("Show the latest sales"); expect(reads.at(-1)).not.toContain("until="); expect(has("Old-sale")).toBe(false);
  });

  it("says when older dates could not repeat the newer hours", async () => {
    await openPeriods(url => url.includes("until=") ? Response.json({ ...older, period: { ...older.period, noOverlap: true } }) : undefined);
    expect(has("too many records to repeat")).toBe(false); await click("Show older sales");
    expect(has("There were too many records to repeat 12 hours of the newer dates here.")).toBe(true); expect(has("may not be shown together")).toBe(true);
  });

  it("keeps the older dates through an access check", async () => {
    await openPeriods(); await click("Show older sales");
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    expect(reads.at(-1)).toContain(until); expect(has("Old-sale")).toBe(true);
  });

  it("keeps what is on screen usable when older dates can't be read, and tries again when asked", async () => {
    let fail = true;
    await openPeriods(url => fail && url.includes("until=") ? Response.json({}, { status: 503 }) : undefined);
    await click("Enter a sale by hand"); await click("Show older sales");
    expect(has("Sales records couldn’t be loaded")).toBe(true); expect(has("Showing sales and pours since")).toBe(true); expect(field("Till record number").disabled).toBe(false);
    fail = false; await click("Show older sales"); expect(has("Old-sale")).toBe(true);
  });

  it("stays on the dates shown after a failed step back and a save, and never carries them to another venue", async () => {
    let fail = true;
    await openPeriods(url => fail && url.includes("until=") ? Response.json({}, { status: 503 }) : undefined);
    await click("Enter a sale by hand"); await click("Show older sales"); fail = false;
    await fill("Wine and bottle size", workspace.packages[0].packageId); await fill("Till record number", "Till-9"); await fill("ml sold", "150"); await fill("When it happened", "2026-10-10T12:00"); await save();
    expect(has("Sales record saved")).toBe(true); expect(reads.at(-1)).not.toContain("until="); expect(has("Old-sale")).toBe(false); expect(has("Showing sales and pours since")).toBe(true);
    await click("Show older sales"); expect(has("Old-sale")).toBe(true);
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    expect(reads.at(-1)).toContain(until); expect(has("Old-sale")).toBe(true);
    const before = reads.length, other = { ...scope, venueId: id(990) };
    serve(() => Response.json({ ...latest, scope: other })); await act(async () => root.render(<PosPanel actorUserId={actorUserId} scope={other} />));
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    expect(reads.length).toBeGreaterThan(before); expect(reads.slice(before).join()).not.toContain("until=");
  });

  it("says trying again won't help when older dates hold too many records", async () => {
    await openPeriods(url => url.includes("until=") ? Response.json({}, { status: 413 }) : undefined); await click("Show older sales");
    expect(has("Trying again won’t help.")).toBe(true); expect(has("Showing sales and pours since")).toBe(true);
  });

  it("says when a saved sale is from other dates than the ones shown", async () => {
    await openPeriods(); await click("Enter a sale by hand");
    await fill("Wine and bottle size", workspace.packages[0].packageId); await fill("Till record number", "Till-9"); await fill("ml sold", "150"); await fill("When it happened", "2026-10-10T12:00"); await save();
    expect(has("Sales record saved")).toBe(true); expect(has("This sale is from other dates than the ones shown below.")).toBe(true);
  });
});

describe("made-up sales file tools", () => {
  const words = /synthetic|mapping|csv/i;
  const mapping = (status: string) => JSON.stringify({ version: 1, actorUserId, scope, draft: emptyMappingDraft(), journal: status ? { status } : null });
  it("are not on a restaurant's screen", async () => {
    await open(); await click("Enter a sale by hand"); await click("Match a sale to a pour"); expect(container.textContent).not.toMatch(words); expect(has("Test sales files")).toBe(false);
    await act(async () => root.unmount()); root = createRoot(container);
    await open({ ...workspace, testFiles: true }); expect(has("Test sales files")).toBe(true); expect(has("Import sales evidence")).toBe(true); expect(has("Review effective source mappings")).toBe(true);
  });

  it("open an unfinished send so it can be finished, then are gone next time", async () => {
    const { version: _v, kind: _k, sourceNamespace: _n, ...draft } = mappingRequest.command, key = mappingRecoveryKey(actorUserId, scope);
    localStorage.setItem(key, JSON.stringify({ version: 1, actorUserId, scope, draft: { ...draft, seriesId: null }, journal: { request: mappingRequest, requestSha256: await posImportSha256(canonicalMappingRequest(mappingRequest)), status: "uncertain" } }));
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(String(init.body)); return Response.json({ actorUserId, scope, canonicalRequest: canonicalMappingRequest(mappingRequest), receipt: mappingReceipt() }); }
      return Response.json(url.includes("/mappings") ? { mappings: mappingCatalog, catalog } : url.includes("/import") ? catalog : workspace);
    }));
    const start = async () => { await act(async () => root.render(<PosPanel actorUserId={actorUserId} scope={scope} />)); await click("Sales records"); };
    const until = async (text: string) => { for (let n = 0; n < 100 && !has(text); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); expect(has(text)).toBe(true); };
    await start(); expect(has("Import sales evidence")).toBe(false);
    await click("Review effective source mappings"); await until("Retry exact saved mapping"); await click("Retry exact saved mapping"); await until("Mapping confirmed");
    expect(posts).toEqual([canonicalMappingRequest(mappingRequest)]);
    await act(async () => root.unmount()); root = createRoot(container); await start(); expect(has("Unfinished test sales file")).toBe(false);
  });

  it("count a send as unfinished only while its result isn't known", async () => {
    const request = await importRequest(), requestSha256 = await posImportSha256(canonicalPosImportRequest(request)), { fileName, content, rows } = request.command;
    const reviews = rows.map(row => ({ ordinal: row.ordinal, disposition: row.disposition, packageId: row.packageId, quantityMl: row.quantityMl === null ? "" : String(row.quantityMl), reason: row.reason }));
    const store = (journal: object) => localStorage.setItem(posImportKey(actorUserId, scope), JSON.stringify({ version: 1, actorUserId, scope, draft: { fileName, content, reviews }, journal: { request, requestSha256, ...journal } }));
    store({ status: "uncertain" }); expect(readPosImportRecovery(actorUserId, scope).journal?.status).toBe("uncertain");
    expect(keptTestFiles(actorUserId, scope)).toEqual({ import: true, mapping: false, mappingImport: false });
    store({ status: "confirmed", acknowledgementSha256: requestSha256, receipt: importReceipt(request) }); expect(readPosImportRecovery(actorUserId, scope).journal?.status).toBe("confirmed");
    expect(keptTestFiles(actorUserId, scope).import).toBe(false);
  });

  it("look again for unfinished sends when they are turned off, and then only offer to finish them", async () => {
    const show = (enabled: boolean, prior: typeof workspace.observations) => act(async () => root.render(<PosTestFiles actorUserId={actorUserId} scope={scope} enabled={enabled} priorRevisions={prior} onConfirmed={() => {}} />));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ mappings: mappingCatalog, catalog })));
    await show(true, []); await click("Review effective source mappings");
    const wait = async (ready: () => boolean) => { for (let n = 0; n < 100 && !ready(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); };
    await wait(() => has("Exact source item key")); expect(has("Exact source item key")).toBe(true);
    const { version: _v, kind: _k, sourceNamespace: _n, ...draft } = mappingRequest.command;
    localStorage.setItem(mappingRecoveryKey(actorUserId, scope), JSON.stringify({ version: 1, actorUserId, scope, draft: { ...draft, seriesId: null }, journal: { request: mappingRequest, requestSha256: await posImportSha256(canonicalMappingRequest(mappingRequest)), status: "uncertain" } }));
    await show(false, []); expect(has("Import sales evidence")).toBe(false); expect(has("Unfinished test sales file")).toBe(true);
    await wait(() => has("Refresh versions and recovery")); await click("Refresh versions and recovery"); await wait(() => has("Retry exact saved mapping"));
    expect(has("Retry exact saved mapping")).toBe(true); expect(has("Exact source item key")).toBe(false);
    localStorage.clear(); await show(false, [observation]); expect(has("Unfinished test sales file")).toBe(true);
    await show(true, []); await show(false, []); expect(container.textContent).toBe("");
  });

  it("stay reachable, one by one, when this device holds an unfinished or unreadable one", async () => {
    const show = async () => { await act(async () => root.unmount()); root = createRoot(container); await act(async () => root.render(<PosTestFiles actorUserId={actorUserId} scope={scope} enabled={false} priorRevisions={[]} onConfirmed={() => {}} />)); };
    localStorage.setItem(mappingRecoveryKey(actorUserId, scope), mapping("")); await show(); expect(container.textContent).toBe("");
    for (const [key, tool] of [[posImportKey(actorUserId, scope), "Import sales evidence"], [mappingRecoveryKey(actorUserId, scope), "Review effective source mappings"], [v2RecoveryKey(actorUserId, scope), "Opt in to synthetic CSV v2 item mapping"]]) {
      localStorage.clear(); localStorage.setItem(key, "unreadable"); await show();
      expect(has("Unfinished test sales file")).toBe(true); expect(container.querySelector("details")!.open).toBe(true);
      expect(container.querySelectorAll("button")).toHaveLength(1); expect(button(tool)).toBeTruthy();
      expect(localStorage.getItem(key)).toBe("unreadable");
    }
  });
});
it("does not touch the saved record while only looking", async () => { await open(); expect(readPosRecovery(actorUserId, scope).draft).toEqual(emptyPosDraft()); expect(localStorage.length).toBe(0); });
