import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readLiveReconciliationWindow } from "@/adapters/pilot/reconciliation";
import { SCOPE, stubDb, threeBottleShortageTables } from "@/adapters/pilot/reconciliation/live-window.fixtures.test-helper";
import { NO_SALES_ACCESS } from "@/domains/pilot/reconciliation/plain-words";
import { VarianceReviewLive } from "./variance-review-live";

vi.mock("motion/react", () => ({ motion: { button: ({ children, whileTap: _tap, transition: _transition, ...dom }: Record<string, unknown>) => createElement("button", dom, children as ReactNode) } }));

const user = "00000000-0000-4000-8000-0000000000aa", otherUser = "00000000-0000-4000-8000-0000000000ab";
const otherVenue = { ...SCOPE, venueId: "00000000-0000-4000-8000-0000000000ac" };
type Asked = { url: string; init?: RequestInit; answer: (body: unknown, status?: number) => Promise<void> };
let asked: Asked[], root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList);
  asked = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => new Promise<Response>(resolve => {
    asked.push({ url, init, answer: (body, status = 200) => act(async () => resolve(Response.json(body, { status }))) });
  })));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const show = (refreshes = 0, actorUserId = user, scope = SCOPE) => act(async () => root.render(<VarianceReviewLive actorUserId={actorUserId} scope={scope} refreshes={refreshes} />));
const returnToTab = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
const text = () => container.textContent!.replace(/\s/g, " ");
const again = () => act(async () => [...container.querySelectorAll("button")].find(item => item.textContent === "Compare counts again")!.click());
const answerFor = (view: object, actorUserId = user) => ({ ...view, actorUserId, context: { businessName: "B", venueName: "V" } });
const real = (tables = threeBottleShortageTables(), includePos = true) => readLiveReconciliationWindow(stubDb(tables).client, SCOPE, { includePos });

describe("VarianceReviewLive", () => {
  it("asks for this business and venue only, and shows what the real reader answers", async () => {
    await show();
    expect(text()).toContain("Comparing your counts…");
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toBe(`/api/pilot/reconciliation?businessId=${SCOPE.tenantId}&venueId=${SCOPE.venueId}`);
    expect(asked[0].init?.method).toBeUndefined();
    await asked[0].answer(answerFor(await real()));
    expect(text()).toContain("1 wine short.");
    expect(text()).toContain("Gap2,250 ml short");
    expect(text()).toContain("May be a pour with no matching sale750 ml");
    expect(text()).toContain("May be a voided or refunded sale750 ml");
    expect(text()).toContain("Not explained yet750 ml");
    expect(text()).toContain("Sales that aren’t matched to a wine couldn’t be checked.");
    expect(text()).not.toMatch(/[0-9a-f]{8}|\d{4}-\d{2}-\d{2}|reconcil|\bPOS\b|sale-1|Check #/i);
  });

  it("shows the no-previous-count and no-sales-access answers of the real reader", async () => {
    const tables = threeBottleShortageTables();
    for (const name of ["pilot_count_sessions", "pilot_count_reconciliations"]) tables[name] = { ...tables[name], data: [(tables[name].data as unknown[])[1]] };
    await show();
    await asked[0].answer(answerFor(await real(tables)));
    expect(text()).toContain("There’s nothing to compare yet."); expect(text()).toContain("There’s no earlier count to compare it with.");
    await again();
    await asked[1].answer(answerFor(await real(threeBottleShortageTables(), false)));
    expect(text()).toContain(NO_SALES_ACCESS); expect(container.querySelector("[data-package-id]")).toBeNull();
  });

  it.each([
    [401, "Sign in to compare your counts."],
    [403, "Your account can’t compare counts here."],
    [503, "The counts couldn’t be compared just now."],
  ])("says a %s in plain words and tries again when asked", async (status, words) => {
    await show();
    await asked[0].answer({ message: "Reconciliation is temporarily unavailable." }, status);
    expect(text()).toContain(words); expect(text()).not.toContain("Reconciliation");
    await again();
    expect(asked).toHaveLength(2); expect(text()).toContain("Comparing your counts…");
    await asked[1].answer(answerFor(await real()));
    expect(text()).toContain("1 wine short.");
  });

  it("treats a lost connection and an answer it can’t read as not compared", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(Response.json({ actorUserId: user, scope: SCOPE })));
    await show(); expect(text()).toContain("couldn’t be compared just now");
    await again(); expect(text()).toContain("couldn’t be compared just now");
  });

  it("asks again when stock is asked for again, keeping the last comparison marked until the new one is here", async () => {
    await show(); await asked[0].answer(answerFor(await real()));
    await show(); expect(asked).toHaveLength(1);
    await show(1); expect(asked).toHaveLength(2);
    expect(text()).toContain("This is the last comparison."); expect(text()).toContain("1 wine short.");
    await asked[1].answer(answerFor({ ...await real(), packages: [] }));
    expect(text()).not.toContain("This is the last comparison."); expect(text()).toContain("There’s nothing to compare yet.");
  });

  it("drops a late answer to an older question", async () => {
    await show(0); await show(1);
    expect(asked[0].init?.signal?.aborted).toBe(true);
    await asked[1].answer(answerFor({ ...await real(), packages: [] }));
    await asked[0].answer(answerFor(await real()));
    expect(text()).toContain("There’s nothing to compare yet."); expect(text()).not.toContain("1 wine short.");
  });

  it.each([["venue", user, otherVenue], ["user", otherUser, SCOPE]] as const)("never shows a previous %s’s comparison, late or already on screen", async (_name, nextUser, nextScope) => {
    const first = await real();
    await show(); await show(0, nextUser, nextScope);
    await asked[0].answer(answerFor(first));
    expect(text()).not.toContain("1 wine short."); expect(text()).toContain("Comparing your counts…");
    await asked[1].answer(answerFor({ ...first, scope: nextScope }, nextUser));
    expect(text()).toContain("1 wine short.");
    await show(); expect(text()).not.toContain("1 wine short.");
  });

  it("hides the last comparison on returning to the tab until access to sales is known again", async () => {
    await show(); await asked[0].answer(answerFor(await real()));
    expect(text()).toContain("1 wine short.");
    await returnToTab();
    expect(asked).toHaveLength(2); expect(text()).toContain("Comparing your counts…");
    expect(text()).not.toContain("1 wine short."); expect(text()).not.toContain("May be");
    await asked[1].answer(answerFor(await real(threeBottleShortageTables(), false)));
    expect(text()).toContain(NO_SALES_ACCESS); expect(text()).not.toContain("1 wine short.");
  });

  it("keeps an earlier comparison hidden when the check on returning fails or is refused", async () => {
    await show(); await asked[0].answer(answerFor(await real()));
    await returnToTab(); await asked[1].answer({}, 503);
    expect(text()).toContain("couldn’t be compared just now"); expect(text()).not.toContain("1 wine short.");
    await again(); await asked[2].answer(answerFor(await real())); expect(text()).toContain("1 wine short.");
    await returnToTab(); await asked[3].answer({}, 403);
    expect(text()).toContain("Your account can’t compare counts here."); expect(text()).not.toContain("1 wine short.");
  });

  it("shows nothing from an answer that names someone else or another venue", async () => {
    await show(); await asked[0].answer(answerFor(await real(), otherUser));
    expect(text()).toContain("for another account or venue"); expect(text()).not.toContain("1 wine short.");
    await again(); await asked[1].answer(answerFor({ ...await real(), scope: otherVenue }));
    expect(text()).toContain("for another account or venue"); expect(text()).not.toContain("1 wine short.");
  });
});
