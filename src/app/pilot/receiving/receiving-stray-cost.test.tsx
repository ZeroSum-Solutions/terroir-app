import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/receiving", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
import { testScope, unavailable } from "./receiving-server.test-helper";
import { receivingTabs, submitEvent } from "./receiving-tabs.test-helper";
import { ReceivingClient } from "./receiving-client";

let web: ReturnType<typeof receivingTabs>, root: Root | null = null, host: HTMLDivElement;
beforeEach(() => { web = receivingTabs(); web.start(); });
afterEach(async () => { await act(async () => root?.unmount()); root = null; host?.remove(); await web.stop(); });
async function screen() { host = document.createElement("div"); document.body.append(host); root = createRoot(host); await act(async () => root!.render(<ReceivingClient initialScope={testScope} />)); await web.wait(); }
const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
const press = async (label: string) => { await act(async () => button(label)!.click()); await web.wait(); };

/** The same receipt is sent without a cost while another window has a cost open for it. Its answer is lost. */
async function sentWithoutItsCost() {
  const setup = await web.open(); await web.row(setup, "Red", "6", "INV-7"); await web.closeAll();
  const priced = await web.open(), plain = await web.open(); await web.price(priced, "12"); web.losing(); await web.save(plain); web.online(); await web.closeAll();
}

describe("a cost whose receipt is already in stock", () => {
  it.each([false, true])("is never put back in the form, and nothing goes on until it is discarded, also after a reload: %s", async (reload) => {
    await sentWithoutItsCost(); let tab = await web.open(); await web.save(tab); await web.wait();
    if (reload) { await web.closeAll(); tab = await web.open(); }
    expect(tab.v.cost).toMatchObject({ stray: "saved", draft: { costAmount: "12", costConfirmed: false } }); expect(tab.v.recoveryBlocked).toBe(true);
    await act(async () => tab.v.cost.setConfirmed(true)); await act(async () => tab.v.search(submitEvent)); await web.save(tab);
    expect(tab.v.cost.draft?.costConfirmed).toBe(false); expect(web.inStock()).toBe(1);
    await act(async () => { await tab.v.cost.abandon(); }); expect(web.server.open()).toBeNull(); expect(tab.v.recoveryBlocked).toBe(false);
    await web.row(tab, "White", "2", "INV-8"); await web.save(tab); expect(web.inStock()).toBe(2);
  });
  it("is shown on the screen with its wine, and only a button to discard it", async () => {
    await sentWithoutItsCost(); await screen(); await press("Retry saved receipt");
    expect(host.textContent).toContain("USD 12 per package for"); expect(host.textContent).toContain("That receipt is already finished");
    expect(host.querySelector("#receiving-count")).toBeNull(); expect(host.querySelector("[data-pilot-receiving-confirm]")).toBeNull(); expect(host.querySelector("#receiving-cost-amount")).toBeNull();
    expect(host.querySelector<HTMLInputElement>("#receiving-query")!.disabled).toBe(true); expect(host.textContent).not.toContain("couldn’t keep or check");
    await press("Discard this cost"); expect(host.querySelector<HTMLInputElement>("#receiving-query")!.disabled).toBe(false); expect(web.server.open()).toBeNull();
  });
});

describe("taking the list of another window that has another wine in the row", () => {
  async function changedToWhite() {
    const setup = await web.open(); await web.row(setup, "Red", "6", "INV-7"); await web.closeAll(); return [await web.open(), await web.open()] as const;
  }
  const toWhite = async (tab: Awaited<ReturnType<typeof web.open>>) => { await act(async () => tab.v.setQuery("White")); await act(async () => tab.v.search(submitEvent)); await web.checked(tab, "6"); };
  it("drops the price typed here, and shows the one the other window kept for its wine", async () => {
    const [mine, other] = await changedToWhite(); await web.price(mine, "12", false); await toWhite(other); await web.price(other, "65");
    await act(async () => mine.v.setPackageCount("7")); await act(async () => mine.v.resolveList("saved")); await web.wait();
    expect(mine.v.attempt?.candidate.approvalId).toBe(web.server.wines.white.approvalId);
    expect(mine.v.cost.draft).toMatchObject({ costAmount: "65", costConfirmed: false, attempt: { candidate: { approvalId: web.server.wines.white.approvalId } } });
    expect(mine.v.notice).toContain("12 USD"); expect(mine.v.notice).toContain("was dropped");
    await act(async () => mine.v.cost.setConfirmed(true)); await web.wait(); await web.save(mine);
    expect(web.server.submissions).toMatchObject([{ approvalId: web.server.wines.white.approvalId, cost: { costMinor: "6500" } }]);
  });
  it("has no cost for the new wine when the other window entered none", async () => {
    const [mine, other] = await changedToWhite(); await web.price(mine, "12", false); await toWhite(other);
    await act(async () => mine.v.setPackageCount("7")); await act(async () => mine.v.resolveList("saved")); await web.wait();
    expect(mine.v.cost.draft).toBeNull(); expect(mine.v.recoveryBlocked).toBe(false);
  });
  it("shows a price that was already kept for the first wine by itself, to be discarded", async () => {
    const [mine, other] = await changedToWhite(); await web.price(mine, "12"); await toWhite(other);
    await act(async () => mine.v.setPackageCount("7")); await act(async () => mine.v.resolveList("saved")); await web.wait();
    expect(mine.v.cost).toMatchObject({ stray: "moved", draft: { costAmount: "12" } }); expect(mine.v.recoveryBlocked).toBe(true); expect(mine.v.attempt?.candidate.approvalId).toBe(web.server.wines.white.approvalId);
    await web.save(mine); expect(web.inStock()).toBe(0);
    await act(async () => { await mine.v.cost.abandon(); }); await web.save(mine);
    expect(web.server.submissions).toHaveLength(1); expect(web.server.submissions[0]).toMatchObject({ approvalId: web.server.wines.white.approvalId }); expect(web.server.submissions[0].cost).toBeUndefined();
  });
  it("keeps the price when it is still the same receipt", async () => {
    const [mine, other] = await changedToWhite(); await web.price(mine, "12", false); await web.checked(other, "8"); await act(async () => other.v.setPackageCount("8"));
    await act(async () => mine.v.setPackageCount("7")); await act(async () => mine.v.resolveList("saved")); await web.wait();
    expect(mine.v.cost.draft).toMatchObject({ costAmount: "12", packageCount: "8", costConfirmed: false });
  });
  it("says so when the kept cost can’t be read, and carries nothing over", async () => {
    const [mine, other] = await changedToWhite(); await web.price(mine, "12", false); await toWhite(other); await web.price(other, "65");
    web.server.before = (path) => path === "/cost-draft" ? unavailable() : undefined;
    await act(async () => mine.v.setPackageCount("7")); await act(async () => mine.v.resolveList("saved")); await web.wait(); web.server.before = null;
    expect(mine.v.cost.draft).toBeNull(); expect(mine.v.notice).toContain("Reload this page");
  });
});

describe("a first look at costs that was refused", () => {
  it("is made again once access is back, also when this browser never knew of the cost", async () => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12"); await web.closeAll(); web.browser(); web.server.costAllowed = false;
    const denied = await web.open(); expect(denied.v.cost.draft).toBeNull(); expect(denied.v.recoveryBlocked).toBe(false); web.server.costAllowed = true;
    await act(async () => denied.v.retryCheckingAccess()); await web.wait();
    expect(denied.v.cost.draft).toMatchObject({ costAmount: "12" }); expect(denied.v.recoveryBlocked).toBe(false);
  });
});
