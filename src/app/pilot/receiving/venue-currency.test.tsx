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
let record: PrivateCostRecord | null, allowed: boolean, currency: string | null, readable: boolean, abandonable: boolean;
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
async function start() {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<Harness />)); await settle();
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
  localStorage.clear(); sessionStorage.clear(); record = null; allowed = true; currency = "EUR"; readable = true; abandonable = true; refuseAt = null; sent = []; settingsReads = 0; holdSettings = null; holdSave = null;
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
    readable = true; await addCost(); expect(value.cost.draft?.costCurrency).toBe("EUR"); expect(settingsReads).toBe(2);
  });
  it("drops a late answer when the receipt is already being sent without a cost", async () => {
    let open: () => void = () => {}, save: () => void = () => {}, saving: Promise<void> | undefined;
    holdSettings = new Promise((resolve) => { open = resolve; }); holdSave = new Promise((resolve) => { save = resolve; });
    await start(); await act(async () => button("Add optional cost per package")!.click());
    await act(async () => { saving = value.confirm(event); await Promise.resolve(); });
    await act(async () => { save(); await saving; }); expect(sent).toHaveLength(1); expect(sent[0].cost).toBeUndefined();
    await act(async () => open()); await settle(); expect(value.cost.draft).toBeNull(); expect(record).toBeNull();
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
    expect(sent).toHaveLength(1); expect(value.notice).toBe(`${WORDS} The old cost was discarded, so add it again.`); expect(host.textContent).not.toMatch(UNSURE);
    expect(record?.state).toBe("abandoned"); expect(value.cost.draft).toBeNull(); expect(value.pending).toBeNull(); expect(value.delivery.row?.status).toBe("review");
    refuseAt = null; await act(async () => value.delivery.confirm()); await addCost(); await act(async () => value.cost.setAmount("5.00")); await act(async () => value.cost.setConfirmed(true));
    await act(async () => value.confirm(event)); expect(sent).toHaveLength(2); expect(sent[1].cost).toMatchObject({ currency: "EUR" }); expect(value.recorded).not.toBeNull();
  });
  it("still says not saved when the old cost can't be discarded", async () => {
    refuseAt = "record"; abandonable = false; await wrongCost(); await act(async () => value.confirm(event));
    expect(value.notice).toBe(`${WORDS} The old cost couldn’t be discarded yet. Try keeping the cost again, then discard it and add it in the right currency.`);
  });
});
