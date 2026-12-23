import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("./receive-access-api", async (original) => ({ ...await original<typeof import("./receive-access-api")>(), loadReceiveAccess: async () => ({ canReceive: true, canCorrect: true }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/receiving", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
import { receivingTabs } from "./receiving-tabs.test-helper";

let web: ReturnType<typeof receivingTabs>;
beforeEach(() => { web = receivingTabs(); web.start(); });
afterEach(async () => { await web.stop(); });

describe("a cost and its receipt, over reloads and windows", () => {
  it("asks for the tick again after a reload, so a tick that was taken back is never used", async () => {
    const first = await web.open(); await web.row(first, "Red", "6", "INV-7"); await web.price(first, "12");
    await act(async () => first.v.cost.setConfirmed(false)); await web.closeAll();
    const again = await web.open();
    expect(again.v.cost.draft).toMatchObject({ costAmount: "12", costConfirmed: false });
    expect(again.v.notice).toContain("tick that it is right");
    await web.save(again);
    expect(web.server.submissions).toEqual([]);
    await act(async () => again.v.cost.setConfirmed(true)); await web.wait(); await web.save(again);
    expect(web.server.submissions).toHaveLength(1);
  });
});
