import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("./cost-api", async (original) => ({ ...await original<typeof import("./cost-api")>(), loadCostPermission: async () => false }));
import { deliveryCandidate, deliveryId as id, deliveryScope } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import { receiptSubmissionSchema } from "@/domains/pilot/receiving/review-draft";
import { ReceivingClient } from "./receiving-client";

const scope = { ...deliveryScope, businessName: "Business", venueName: "Venue", role: "staff" };
const REAPPROVED = id(801);
type Body = ReturnType<typeof receiptSubmissionSchema.parse>;
let root: Root, container: HTMLDivElement, approval: string, posts: Body[], stock: Map<string, Body>;
let answers: ("lost" | "never arrived" | "invalid" | "conflict" | "unavailable")[];

/** Like the ledger, it looks for the operation key before it looks at the approval. */
async function server(raw: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(raw);
  if (url.includes("/receiving/lookup")) return Response.json({ scope, result: { kind: "exact", confirmable: true, candidate: { ...deliveryCandidate, approvalId: approval } } });
  if (init?.method !== "POST") return Response.json({ scope });
  const submission = receiptSubmissionSchema.parse(JSON.parse(String(init.body))), answer = answers.shift(); posts.push(submission);
  if (answer === "never arrived") throw new Error("No answer");
  if (answer === "invalid") return Response.json({ message: "Check the product, quantity and reference, then try again." }, { status: 400 });
  if (answer === "conflict") return Response.json({ code: "stock_operation_conflict", message: "This request was already submitted with different details." }, { status: 409 });
  if (answer === "unavailable") return Response.json({ message: "Pilot data is temporarily unavailable." }, { status: 503 });
  if (!stock.has(submission.operationKey)) {
    if (submission.approvalId !== approval) return Response.json({ code: "stock_approval_unavailable", message: "Pilot data is temporarily unavailable." }, { status: 503 });
    stock.set(submission.operationKey, submission);
  }
  if (answer === "lost") throw new Error("No answer");
  return Response.json({ scope, status: "committed", canonicalSubmission: JSON.stringify(submission), receipt: { operationKey: submission.operationKey, receiptId: id(900), committedAt: "2026-12-22T00:00:00Z" }, balance: null });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); sessionStorage.clear(); approval = deliveryCandidate.approvalId; posts = []; stock = new Map(); answers = [];
  vi.stubGlobal("fetch", vi.fn(server));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const input = (name: string) => container.querySelector<HTMLInputElement>(`#${name}`)!;
const notice = () => container.querySelector("[data-pilot-receiving-notice]")?.textContent ?? "";
const kept = (part: string) => Object.keys(localStorage).filter((key) => key.includes(part));
const copies = () => Object.keys(localStorage).filter((key) => key.startsWith("terroir:pending-receipt:")).length;
async function settle() { for (let turn = 0; turn < 3; turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); }
async function press(selector: string) { await act(async () => container.querySelector<HTMLButtonElement>(selector)!.click()); await settle(); }
async function type(name: string, value: string) {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(name), value); input(name).dispatchEvent(new Event("input", { bubbles: true })); });
}
async function mount() { container = document.createElement("div"); document.body.append(container); root = createRoot(container); await act(async () => root.render(<ReceivingClient initialScope={scope} />)); await settle(); }
async function reload() { await act(async () => root.unmount()); container.remove(); await mount(); }
async function check() { await act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent === "These numbers are right")!.click()); }
const find = () => press("[data-pilot-receiving-search]"), send = () => press("[data-pilot-receiving-confirm]");
/** The retry is off, and neither a second click nor the form itself sends anything. */
async function expectNothingMoreSent() {
  const sent = posts.length, button = container.querySelector<HTMLButtonElement>("[data-pilot-receiving-confirm]"); if (!button) return;
  expect(button.disabled).toBe(true); await send();
  await act(async () => button.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); await settle(); expect(posts).toHaveLength(sent);
}
/** Eight ordered, seven arrived, one turned away: six accepted, with a reason. */
async function enter() {
  await mount(); await type("receiving-query", "River Red"); await find();
  for (const [name, value] of [["receiving-count", "6"], ["receiving-source", "INV-42"], ["delivery-planned", "8"], ["delivery-arrived", "7"], ["delivery-excluded", "1"], ["delivery-note", "one broken"]]) await type(name, value);
  await act(async () => { const select = container.querySelector<HTMLSelectElement>("#delivery-disposition")!; select.value = "damage"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await check();
}
function expectReleased() {
  expect(notice()).toContain("Nothing was added to stock"); expect(notice()).toContain("Choose its wine again");
  expect(copies()).toBe(0); expect(stock.size).toBe(0);
  expect(input("receiving-query").disabled).toBe(false); expect(input("receiving-query").value).toBe("River Red");
  expect(container.querySelector("[data-pilot-receiving-confirm]")).toBeNull();
}
async function expectSavedOnceAfterChoosingAgain() {
  const refused = posts.at(-1)!; await find();
  expect(["receiving-count", "receiving-source", "delivery-planned", "delivery-arrived", "delivery-excluded", "delivery-note"].map((name) => input(name).value)).toEqual(["6", "INV-42", "8", "7", "1", "one broken"]);
  await check(); await send();
  expect([...stock.values()]).toEqual([{ ...refused, approvalId: REAPPROVED, operationKey: posts.at(-1)!.operationKey }]);
  expect(posts.at(-1)!.operationKey).not.toBe(refused.operationKey);
  expect(container.querySelector("[data-pilot-receiving-recorded]")).not.toBeNull();
}

describe("a manual receipt whose wine left the list before it was saved", () => {
  it("opens again with its numbers, says nothing went into stock and is saved once after the wine is chosen again", async () => {
    await enter(); approval = REAPPROVED; await send();
    expectReleased(); await expectSavedOnceAfterChoosingAgain();
  });
  it("stays open after a reload", async () => {
    await enter(); approval = REAPPROVED; await send(); await reload();
    expect(copies()).toBe(0); expect(input("receiving-query").disabled).toBe(false); expect(input("receiving-query").value).toBe("River Red");
    await expectSavedOnceAfterChoosingAgain();
  });
  it("opens after a reload and a retry, when the first try got no answer and never arrived", async () => {
    answers = ["never arrived"]; await enter(); await send(); expect(copies()).toBe(1);
    approval = REAPPROVED; await reload(); expect(input("receiving-query").disabled).toBe(true); await send();
    expect(posts[1]).toEqual(posts[0]); expectReleased(); await expectSavedOnceAfterChoosingAgain();
  });
  it("is confirmed, not opened, when the first try got no answer but is in stock", async () => {
    answers = ["lost"]; await enter(); await send(); approval = REAPPROVED; await send();
    expect(posts[1]).toEqual(posts[0]); expect(stock.size).toBe(1); expect(copies()).toBe(0);
    expect(container.querySelector("[data-pilot-receiving-recorded]")).not.toBeNull();
  });
  it.each(["invalid", "conflict", "unavailable", "lost"] as const)("keeps the receipt locked on any other answer: %s", async (answer) => {
    answers = [answer]; await enter(); await send(); expect(kept("refused-receipts")).toEqual([]);
    for (const again of [async () => {}, reload]) {
      await again(); expect(copies()).toBe(1); expect(input("receiving-query").disabled).toBe(true); expect(input("receiving-count").disabled).toBe(true);
      expect(container.querySelector("[data-pilot-receiving-confirm]")!.textContent).toBe("Retry saved receipt");
    }
    await send(); expect(posts[1]).toEqual(posts[0]); expect(stock.size).toBe(1);
  });
  it("sends nothing more when the browser can't clear its copy, and opens after a reload without sending again", async () => {
    await enter(); approval = REAPPROVED;
    const stuck = vi.spyOn(localStorage, "removeItem").mockImplementation(() => { throw new Error("storage unavailable"); });
    await send(); expect(copies()).toBe(1); expect(input("receiving-query").disabled).toBe(true); expect(notice()).toContain("Reload this page");
    await expectNothingMoreSent(); stuck.mockRestore(); await reload();
    expect(posts).toHaveLength(1); expect(copies()).toBe(0); expect(input("receiving-query").disabled).toBe(false); await expectSavedOnceAfterChoosingAgain();
  });
  /** A browser that keeps `writes` more changes once the refusal is in, and then none. */
  function failingAfter(writes: number) {
    const real = { set: localStorage.setItem.bind(localStorage), remove: localStorage.removeItem.bind(localStorage) };
    const count = () => { if (posts.length && writes-- <= 0) throw new Error("storage unavailable"); };
    const spies = [vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => { count(); real.set(key, value); }), vi.spyOn(localStorage, "removeItem").mockImplementation((key) => { count(); real.remove(key); })];
    return () => spies.forEach((spy) => spy.mockRestore());
  }
  // The steps are: the refused key is kept, the copy goes, the delivery row opens, the entry form is kept. Later numbers are there so that an added write is tested too.
  it.each([[0, "sent"], [1, "edited"], [2, "edited"], [3, "edited"], [4, "edited"], [5, "edited"]] as const)("keeps every number when the browser stops keeping changes after %i writes, and after a reload the receipt can only be %s", async (writes, next) => {
    await enter(); approval = REAPPROVED; const works = failingAfter(writes); await send();
    if (writes < 4) { expect(notice()).toContain("Reload this page"); expect(notice()).not.toContain("Nothing was added to stock"); expect(input("receiving-query").disabled).toBe(true); await expectNothingMoreSent(); }
    works(); await reload();
    expect(["receiving-count", "receiving-source"].map((name) => input(name)?.value)).toEqual(next === "sent" ? ["6", "INV-42"] : [undefined, undefined]);
    expect(input("receiving-query").disabled).toBe(next === "sent"); expect(container.querySelector("[data-pilot-receiving-confirm]") !== null).toBe(next === "sent");
    if (next === "sent") { expect(input("receiving-count").disabled).toBe(true); await send(); expect(posts).toHaveLength(2); expect(posts[1]).toEqual(posts[0]); expectReleased(); }
    await expectSavedOnceAfterChoosingAgain();
  });
  /** Two tabs hold the same receipt: the other one puts the browser's copy back between this tab removing it and opening the row. */
  async function sendAndCopyComesBack() {
    const set = localStorage.setItem.bind(localStorage), remove = localStorage.removeItem.bind(localStorage); let copy: [string, string] | null = null;
    const spies = [vi.spyOn(localStorage, "removeItem").mockImplementation((key) => { if (key.startsWith("terroir:pending-receipt:")) copy = [key, localStorage.getItem(key)!]; remove(key); }),
      vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => { if (copy) set(...copy); copy = null; set(key, value); })];
    await send(); spies.forEach((spy) => spy.mockRestore()); expect(copies()).toBe(1); expect(input("receiving-query").disabled).toBe(false);
  }
  async function copyComesBack() { await enter(); approval = REAPPROVED; await sendAndCopyComesBack(); }
  /** The refused copy is gone for good, there is one row, and only a new request is sent. */
  async function expectOpenAfterReload() {
    const sent = posts.length; await reload(); expect(copies()).toBe(0); expect(posts).toHaveLength(sent); expect(input("receiving-query").disabled).toBe(false);
    expect(JSON.parse(localStorage.getItem(kept(":delivery:v1:")[0])!).rows).toMatchObject([{ status: "review", accepted: "6" }]);
  }
  it("drops a refused copy that another tab put back, after a reload", async () => {
    await copyComesBack(); await expectOpenAfterReload(); await expectSavedOnceAfterChoosingAgain();
  });
  it("drops it without a reload too, when the wine is chosen again and saved", async () => {
    await copyComesBack(); await expectSavedOnceAfterChoosingAgain(); expect(posts).toHaveLength(2); expect(copies()).toBe(0);
  });
  it("drops it when the wine was searched twice, so that the row no longer carries the key's own number", async () => {
    await enter(); await find(); await check(); approval = REAPPROVED; await sendAndCopyComesBack();
    expect(JSON.parse(localStorage.getItem(kept(":delivery:v1:")[0])!).rows[0].id).not.toBe(posts[0].operationKey);
    await expectOpenAfterReload(); await expectSavedOnceAfterChoosingAgain();
  });
  it("keeps an invoice number that was corrected after the refusal", async () => {
    await copyComesBack(); await find(); await type("receiving-source", "INV-43"); await expectOpenAfterReload();
    expect(input("receiving-source").value).toBe("INV-43"); await check(); await send(); expect([...stock.values()]).toMatchObject([{ sourceRef: "INV-43", packageCount: 6 }]);
  });
  it("stays open when the search box was cleared before the reload", async () => {
    await copyComesBack(); await type("receiving-query", ""); await expectOpenAfterReload();
    await type("receiving-query", "River Red"); await expectSavedOnceAfterChoosingAgain();
  });
  it("leaves the row alone when another tab got the same refusal first, and opens it after a reload if that tab did not", async () => {
    await enter(); approval = REAPPROVED; const row = () => localStorage.getItem(kept(":delivery:v1:")[0]); let before: string | null = null;
    vi.mocked(fetch).mockImplementation(async (raw, init) => {
      const answer = await server(raw, init); if (init?.method !== "POST") return answer; before = row();
      const { actorUserId, businessId, venueId } = deliveryScope;
      localStorage.setItem(`terroir:refused-receipts:${actorUserId}:${businessId}:${venueId}`, JSON.stringify({ version: 1, scope: { actorUserId, businessId, venueId }, keys: [posts[0].operationKey] })); return answer;
    });
    await send(); expect(before).toContain('"status":"prepared"'); expect(row()).toBe(before); expect(notice()).toContain("Reload this page"); expect(notice()).not.toContain("Nothing was added to stock"); await expectNothingMoreSent();
    vi.mocked(fetch).mockImplementation(server); await expectOpenAfterReload(); await expectSavedOnceAfterChoosingAgain();
  });
  it("says nothing about the stock when another tab has already chosen the wine again and saved the receipt", async () => {
    await enter(); approval = REAPPROVED;
    vi.mocked(fetch).mockImplementation(async (raw, init) => {
      const answer = await server(raw, init); if (init?.method !== "POST") return answer;
      // The other tab opened the row, saved it under a new key and cleared its copy before this refusal arrived.
      const key = Object.keys(localStorage).find((name) => name.includes(":delivery:v1:"))!, draft = JSON.parse(localStorage.getItem(key)!), row = draft.rows[0], again = { ...posts[0], operationKey: id(802), approvalId: REAPPROVED };
      stock.set(again.operationKey, again); Object.keys(localStorage).filter((name) => name.startsWith("terroir:pending-receipt:")).forEach((name) => localStorage.removeItem(name));
      localStorage.setItem(key, JSON.stringify({ ...draft, activeRowId: null, rows: [{ ...row, status: "recorded", operationKey: again.operationKey, submission: again, candidate: { ...row.candidate, approvalId: REAPPROVED }, receipt: { operationKey: again.operationKey, receiptId: id(900), committedAt: "2026-12-22T00:00:00Z" } }] }));
      return answer;
    });
    await send(); expect(stock.size).toBe(1); expect(notice()).toContain("Reload this page"); expect(notice()).not.toContain("Nothing was added to stock");
    await reload(); expect(copies()).toBe(0); expect(input("receiving-query").disabled).toBe(false);
  });
  it("keeps a receipt from before the delivery list as it was sent, and says nothing about the stock", async () => {
    answers = ["never arrived"]; await enter(); await send(); await act(async () => root.unmount()); container.remove();
    Object.keys(localStorage).filter((key) => !key.startsWith("terroir:pending-receipt:")).forEach((key) => localStorage.removeItem(key));
    approval = REAPPROVED; await mount(); await send(); expect(posts).toHaveLength(2); expect(posts[1]).toEqual(posts[0]);
    const row = JSON.parse(localStorage.getItem(Object.keys(localStorage).find((key) => key.includes(":delivery:v1:"))!)!).rows[0]; expect(row).toMatchObject({ status: "legacy_pending", submission: posts[0] });
    expect(copies()).toBe(1); expect(notice()).not.toBe(""); expect(notice()).not.toContain("Nothing was added to stock");
    const retry = container.querySelector<HTMLButtonElement>("[data-pilot-receiving-confirm]")!; expect(retry.textContent).toBe("Retry saved receipt"); expect(retry.disabled).toBe(false);
  });
});
