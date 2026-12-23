import { act, useEffect, type FormEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReceiving } from "./use-receiving";
import { ReceivingCostReview } from "./receiving-cost-review";
import { privateCostRecordSchema, type PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";

/** The venue's currency on the receiving screen: where a cost starts, and what a refusal for its currency leaves behind. */
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { actorUserId: id(1), businessId: id(2), venueId: id(3) };
const named = { ...scope, businessName: "Business", venueName: "Venue", role: "owner" };
const candidate = { approvalId: id(4), packageId: id(5), producerName: "Producer", wineName: "Wine", vintageKind: "unknown" as const, vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "wine" };
const event = { preventDefault() {} } as FormEvent<HTMLFormElement>;
const WORDS = "Not saved: this venue records costs in EUR, and this cost is in another currency. Enter the cost in EUR, check the amount, then save again.";
const refused = () => Response.json({ code: "stock_currency_mismatch", message: WORDS }, { status: 400 });
let value: ReturnType<typeof useReceiving>, root: Root | null, host: HTMLDivElement;
let record: PrivateCostRecord | null, allowed: boolean, currency: string | null, readable: boolean, abandonable: boolean, loseAbandon: boolean;
let refuseAt: "prepare" | "record" | null, sent: Record<string, unknown>[], settingsReads: number, holdSettings: Promise<void> | null, holdSave: Promise<void> | null;

function Harness() {
  const receiving = useReceiving({ businessId: scope.businessId, venueId: scope.venueId });
  useEffect(() => { value = receiving; });
  return <><ReceivingCostReview cost={receiving.cost} disabled={Boolean(receiving.pending || receiving.busy)} canDiscard /><output>{receiving.notice}</output></>;
}
async function fetcher(raw: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(raw), "http://localhost");
  if (url.pathname.endsWith("/catalog")) return Response.json({ scope: named });
  if (url.pathname.endsWith("/cost-permission")) return Response.json({ scope, canEnterAndViewCost: allowed });
  if (url.pathname.endsWith("/venue-settings")) {
    settingsReads += 1; if (holdSettings) await holdSettings;
    if (!readable) return Response.json({ code: "SETUP_UNAVAILABLE", message: "Unavailable." }, { status: 503 });
    return Response.json({ version: 1, businessId: scope.businessId, venueId: scope.venueId, settingsVersion: 1, timeZone: null, dayStartHour: null, currency, updatedAt: null, canEdit: false, recordedCurrencies: null, accountId: scope.actorUserId });
  }
  if (url.pathname.endsWith("/cost-draft")) {
    if (init?.method !== "POST") return Response.json({ scope, record });
    const body = JSON.parse(String(init.body));
    if (body.action === "prepare" && refuseAt === "prepare") return refused();
    if (body.action === "abandon" && !abandonable) return Response.json({ message: "Unavailable." }, { status: 503 });
    const revision = (record?.id === body.id ? record!.revision : 0) + 1;
    record = privateCostRecordSchema.parse(body.action === "save" ? { version: 1, id: body.id, revision, state: "draft", scope, draft: body.draft, submission: null }
      : { ...record, revision, state: body.action === "prepare" ? "prepared" : "abandoned", submission: body.action === "prepare" ? body.submission : null });
    if (body.action === "abandon" && loseAbandon) throw new TypeError("network");
    return Response.json({ scope, record });
  }
  if (url.pathname.endsWith("/lookup")) return Response.json({ scope: named, result: { kind: "exact", confirmable: true, candidate } });
  if (url.pathname === "/api/pilot/receiving") {
    const body = JSON.parse(String(init?.body)); sent.push(body); if (holdSave) await holdSave;
    if (refuseAt === "record") return refused();
    return Response.json({ scope: named, status: "committed", canonicalSubmission: JSON.stringify(receiptSubmissionSchema.parse(body)), receipt: { operationKey: body.operationKey, receiptId: id(20), committedAt: "2026-10-14T00:00:00Z" }, balance: null });
  }
  return Response.json({}, { status: 503 });
}
const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === name);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function open() {
  if (root) await act(async () => root!.unmount());
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<Harness />)); await settle();
}
async function start() {
  await open();
  await act(async () => value.setQuery("Wine")); await act(async () => value.search(event));
  await act(async () => value.setSourceRef("Invoice"));
  await act(async () => value.delivery.edit({ planned: "1", arrived: "1", excluded: "0" }));
  await act(async () => value.delivery.confirm());
}
async function addCost() { await act(async () => button("Add optional cost per package")!.click()); await settle(); }
async function wrongCost() {
  await start(); await addCost();
  await act(async () => value.cost.setCurrency("USD")); await act(async () => value.cost.setAmount("5.00")); await act(async () => value.cost.setConfirmed(true));
}
/** What a person would read after a refusal: never that the outcome is open. */
const UNSURE = /may already be|isn’t confirmed|didn’t get an answer|don't know|couldn’t be checked/i;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear(); record = null; allowed = true; currency = "EUR"; readable = true; abandonable = true; loseAbandon = false; refuseAt = null; sent = []; settingsReads = 0; holdSettings = null; holdSave = null;
  let key = 30; vi.stubGlobal("crypto", { randomUUID: () => id(key++) }); vi.stubGlobal("fetch", vi.fn(fetcher));
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("where a cost starts", () => {
  it("starts in the venue's currency", async () => {
    await start(); await addCost();
    expect(value.cost.draft?.costCurrency).toBe("EUR"); expect(value.cost.draft?.costConfirmed).toBe(false);
  });
  it("asks when the venue has none, and starts nothing before an answer", async () => {
    currency = null; await start(); await addCost();
    expect(value.cost.draft).toBeNull(); expect(record).toBeNull();
    const choice = host.querySelector("select")!; expect(choice.value).toBe(""); expect(host.textContent).toContain("This venue has no currency yet");
    expect(button("Add the cost")!.disabled).toBe(true);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(choice, "GBP"); choice.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => button("Add the cost")!.click()); await settle();
    expect(value.cost.draft?.costCurrency).toBe("GBP");
  });
  it("starts nothing when the currency can't be read, and tries again on request", async () => {
    readable = false; await start(); await addCost();
    expect(value.cost.draft).toBeNull(); expect(host.querySelector("[role=alert]")?.textContent).toContain("couldn’t check which currency");
    expect(settingsReads).toBe(1);
    readable = true; await addCost(); expect(value.cost.draft?.costCurrency).toBe("EUR");
  });
  it("drops a late answer when the receipt is already being sent without a cost", async () => {
    let open: () => void = () => {}, save: () => void = () => {}, saving: Promise<void> | undefined;
    holdSettings = new Promise((resolve) => { open = resolve; }); holdSave = new Promise((resolve) => { save = resolve; });
    await start(); await act(async () => button("Add optional cost per package")!.click());
    await act(async () => { saving = value.confirm(event); await Promise.resolve(); });
    await act(async () => { save(); await saving; }); expect(sent).toHaveLength(1); expect(sent[0].cost).toBeUndefined();
    await act(async () => open()); await settle(); expect(value.cost.draft).toBeNull(); expect(record).toBeNull();
  });
  it("drops an answer that comes before the screen shows that the receipt is being sent", async () => {
    let open: () => void = () => {}, save: () => void = () => {}, saving: Promise<void> | undefined;
    holdSettings = new Promise((resolve) => { open = resolve; }); holdSave = new Promise((resolve) => { save = resolve; });
    await start(); await act(async () => button("Add optional cost per package")!.click());
    // One act: nothing is drawn between sending and the answer.
    await act(async () => { saving = value.confirm(event); open(); await new Promise((resolve) => setTimeout(resolve, 0)); }); await settle();
    expect(sent).toHaveLength(1); expect(value.cost.draft).toBeNull(); expect(record).toBeNull();
    await act(async () => { save(); await saving; }); expect(value.recorded).not.toBeNull(); expect(record).toBeNull();
  });
  it("shows and reads nothing for someone without access to costs", async () => {
    allowed = false; await start();
    expect(host.querySelector("button, select, fieldset")).toBeNull(); expect(settingsReads).toBe(0); expect(host.textContent).not.toContain("EUR");
  });
});

describe("a cost in another currency", () => {
  it("is refused before anything is sent, keeps the cost open, and is saved after the correction", async () => {
    refuseAt = "prepare"; await wrongCost(); await act(async () => value.confirm(event));
    expect(sent).toHaveLength(0); expect(value.notice).toBe(WORDS); expect(host.textContent).not.toMatch(UNSURE);
    expect(value.cost.draft).toMatchObject({ costAmount: "5.00", costCurrency: "USD" });
    expect(value.pending).toBeNull(); expect(value.cost.hasBoundPending).toBe(false); expect(value.recoveryBlocked).toBe(false); expect(value.delivery.row?.status).toBe("review");
    refuseAt = null; await act(async () => value.delivery.confirm());
    await act(async () => value.cost.setCurrency("EUR")); await act(async () => value.cost.setConfirmed(true)); await act(async () => value.confirm(event));
    expect(sent).toHaveLength(1); expect(sent[0].cost).toMatchObject({ costMinor: "500", currency: "EUR" }); expect(value.recorded).not.toBeNull();
  });
  it("is refused when it is recorded: nothing waits, and the old cost is gone", async () => {
    refuseAt = "record"; await wrongCost(); await act(async () => value.confirm(event));
    expect(sent).toHaveLength(1); expect(value.notice).toBe(`${WORDS} The old cost was discarded, so check the numbers of its row again and add the cost again.`); expect(host.textContent).not.toMatch(UNSURE);
    expect(record?.state).toBe("abandoned"); expect(value.cost.draft).toBeNull(); expect(value.pending).toBeNull(); expect(value.delivery.row?.status).toBe("review");
    refuseAt = null; await act(async () => value.delivery.confirm()); await addCost(); await act(async () => value.cost.setAmount("5.00")); await act(async () => value.cost.setConfirmed(true));
    await act(async () => value.confirm(event)); expect(sent).toHaveLength(2); expect(sent[1].cost).toMatchObject({ currency: "EUR" }); expect(value.recorded).not.toBeNull();
  });
  it("still says not saved when the old cost can't be discarded", async () => {
    refuseAt = "record"; abandonable = false; await wrongCost(); await act(async () => value.confirm(event));
    expect(value.notice).toBe(`${WORDS} The old cost couldn’t be discarded yet. Try keeping the cost again, then discard it and add it in the right currency.`);
  });
});

describe("a discarded cost opens its row again", () => {
  /** Nothing goes out until the numbers are checked again; then the receipt goes with a cost, under its first key. */
  async function finishWithCost(numbers = false) {
    const before = sent.length;
    expect(record?.state).toBe("abandoned"); expect(value.pending).toBeNull(); expect(value.recoveryBlocked).toBe(false);
    expect(value.delivery.row).toMatchObject({ status: "review", confirmedRevision: null, submission: null });
    await act(async () => value.confirm(event)); expect(sent).toHaveLength(before);
    if (numbers) await act(async () => value.delivery.edit({ planned: "1", arrived: "1", excluded: "0" }));
    refuseAt = null; loseAbandon = false; await act(async () => value.delivery.confirm()); await addCost();
    await act(async () => value.cost.setAmount("5.00")); await act(async () => value.cost.setConfirmed(true)); await act(async () => value.confirm(event));
    expect(sent).toHaveLength(before + 1); expect(sent.at(-1)!.cost).toMatchObject({ costMinor: "500", currency: "EUR" });
    expect(sent.at(-1)!.operationKey).toBe(sent[0].operationKey); expect(value.recorded).not.toBeNull();
  }
  it("on a device that only knows the receipt from the server", async () => {
    refuseAt = "record"; abandonable = false; await wrongCost(); await act(async () => value.confirm(event)); expect(record?.state).toBe("prepared");
    localStorage.clear(); abandonable = true; await open(); expect(value.delivery.row?.status).toBe("legacy_pending");
    await act(async () => value.confirm(event)); expect(sent).toHaveLength(2);
    await finishWithCost(true);
  });
  it("after the answer to the discard was lost", async () => {
    refuseAt = "record"; loseAbandon = true; await wrongCost(); await act(async () => value.confirm(event));
    expect(record?.state).toBe("abandoned"); expect(value.recoveryBlocked).toBe(true);
    await act(async () => value.confirm(event)); expect(sent).toHaveLength(1);
    await act(async () => { await value.cost.retryRetention(); }); expect(value.notice).toContain("Check the numbers");
    await finishWithCost();
  });
  it("after the answer was lost and the page was loaded again", async () => {
    refuseAt = "record"; loseAbandon = true; await wrongCost(); await act(async () => value.confirm(event));
    await open(); expect(value.notice).toContain("Check the numbers"); await finishWithCost();
  });
  it("after the answer was lost on a device that only knows the receipt from the server", async () => {
    refuseAt = "record"; abandonable = false; await wrongCost(); await act(async () => value.confirm(event));
    localStorage.clear(); abandonable = true; loseAbandon = true; await open(); await act(async () => value.confirm(event));
    await open(); await finishWithCost(true);
  });
  it("also when the cost was discarded elsewhere before anything was sent", async () => {
    await wrongCost(); expect(value.delivery.row).toMatchObject({ status: "review", confirmedRevision: value.delivery.row!.revision });
    record = { ...record!, revision: record!.revision + 1, state: "abandoned" }; await open();
    expect(value.cost.draft).toBeNull(); expect(value.delivery.row).toMatchObject({ status: "review", confirmedRevision: null });
    await act(async () => value.confirm(event)); expect(sent).toHaveLength(0);
  });
  it("only once the browser keeps the open row; until then nothing is sent, also after loading the page again", async () => {
    refuseAt = "record"; loseAbandon = true; await wrongCost(); await act(async () => value.confirm(event));
    const write = localStorage.setItem.bind(localStorage); let full = true;
    const storage = vi.spyOn(localStorage, "setItem").mockImplementation((key: string, text: string) => { if (full && key.includes(":delivery:")) throw new Error("full"); write(key, text); });
    try {
      await act(async () => { await value.cost.retryRetention(); }); expect(value.recoveryBlocked).toBe(true); expect(value.notice).toContain("couldn’t open its row");
      await act(async () => value.confirm(event)); expect(sent).toHaveLength(1);
      await open(); expect(value.recoveryBlocked).toBe(true); await act(async () => value.confirm(event)); expect(sent).toHaveLength(1);
      full = false; await open(); await finishWithCost();
    } finally { storage.mockRestore(); }
  });
});

describe("a refusal while access to costs is taken away", () => {
  it("says that access changed, not to try again", async () => {
    refuseAt = "record"; await wrongCost(); vi.mocked(fetch).mockImplementation(async (raw, init) => { const answer = await fetcher(raw, init); if (new URL(String(raw), "http://localhost").pathname === "/api/pilot/receiving") allowed = false; return answer; });
    await act(async () => value.confirm(event)); expect(value.notice).toBe("Your access to costs changed."); expect(value.recoveryBlocked).toBe(true);
  });
});

describe("the currency of a cost being entered", () => {
  it("can be another one, with a warning beside it while it is", async () => {
    await start(); await addCost(); await settle(); expect(host.textContent).not.toContain("This venue records costs in");
    await act(async () => value.cost.setCurrency("USD")); await settle(); expect(host.textContent).toContain("This venue records costs in EUR, so a cost in USD can’t be saved.");
    await act(async () => value.cost.setCurrency("EUR")); await settle(); expect(host.textContent).not.toContain("can’t be saved");
  });
  it.each(["none set", "unreadable"])("has no warning when the venue's is %s", async (state) => {
    await start(); await addCost(); if (state === "none set") currency = null; else readable = false;
    await open(); await act(async () => value.cost.setCurrency("USD")); await settle(); expect(host.textContent).not.toContain("can’t be saved");
  });
});
