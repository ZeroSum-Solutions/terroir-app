import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEMO_CLOSING_SHIFT_IDS,
  DEMO_CUTOFF_AT,
  buildDemoClosingShiftInput,
  buildDemoClosingShiftWindow,
  buildIncompleteHistoryDemoWindow,
  runScopedReconciliation,
} from "@/adapters/pilot/reconciliation";
import { VarianceReviewPanel } from "./variance-review-panel";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("VarianceReviewPanel", () => {
  it("renders live closing-shift cutoff, amounts, invariant note, and clickable evidence citations", async () => {
    const view = buildDemoClosingShiftWindow();
    const onSelectCitation = vi.fn();

    await act(async () => {
      root.render(<VarianceReviewPanel view={view} onSelectCitation={onSelectCitation} />);
    });

    const text = container.textContent ?? "";
    expect(text).toContain("Exact count records observed quantity; reconciliation explains movements separately.");
    expect(text).toContain(DEMO_CUTOFF_AT);
    expect(text).toContain("1,350 ml");
    expect(text).toContain("975 ml");
    expect(text).toContain("-300 ml");
    expect(text).toContain("-75 ml");
    expect(text).toContain("Unlinked pour");
    expect(text).toContain("Void or refund");
    expect(text).toContain("1 linked sale+pour pair counted once.");
    expect(text).toContain("Synthetic closing shift (demo)");

    const evidenceButton = container.querySelector<HTMLButtonElement>(
      `button[data-evidence-id="${DEMO_CLOSING_SHIFT_IDS.unlinkedPourId}"]`,
    );
    expect(evidenceButton).not.toBeNull();
    await act(async () => evidenceButton!.click());

    expect(onSelectCitation).toHaveBeenCalledWith(
      expect.objectContaining({ id: DEMO_CLOSING_SHIFT_IDS.unlinkedPourId, kind: "event" }),
    );
    const region = container.querySelector('[role="region"][aria-label="Selected evidence"]');
    expect(region?.textContent).toContain(DEMO_CLOSING_SHIFT_IDS.unlinkedPourId);
  });

  it("renders an explicit unavailable state when history is incomplete without fabricating zero variance", async () => {
    const ambiguous = buildIncompleteHistoryDemoWindow();
    await act(async () => {
      root.render(<VarianceReviewPanel view={ambiguous} />);
    });

    const pkgCard = container.querySelector('[data-reconciliation-status="unavailable"]');
    expect(pkgCard).not.toBeNull();
    expect(container.textContent).toContain("Reconciliation unavailable");
    expect(container.textContent).toContain("975 ml");
    expect(container.textContent).toContain("Conflicting POS source revisions");
    expect(container.textContent).not.toContain("1,350 ml");

    const incomplete = runScopedReconciliation(buildDemoClosingShiftInput(), {
      historyIncomplete: true,
      historyReason: "Opening stock count is missing for this shift.",
    });
    await act(async () => {
      root.render(<VarianceReviewPanel view={incomplete} />);
    });

    expect(container.textContent).toContain("Opening stock count is missing for this shift.");
    expect(container.querySelector('[data-reconciliation-status="unavailable"]')).not.toBeNull();
    expect(container.textContent).toContain("Unavailable");
    expect(container.textContent).toContain("975 ml");
  });

  it("shows each wine's own count times, a wine nobody counted, and why a partial report may be short", async () => {
    const view = buildDemoClosingShiftWindow();
    const [compared] = view.packages;
    const { packages: [refused] } = buildIncompleteHistoryDemoWindow();
    if (refused.status !== "unavailable") throw new Error("expected an unavailable row");
    const window = { openingBasis: "count" as const, openingSessionIds: ["a"], closingSessionIds: ["b"] };
    await act(async () => {
      root.render(<VarianceReviewPanel view={{
        ...view, status: "partial", unavailableReason: "Wines counted earlier may be missing.",
        packages: [
          { ...compared, packageId: "p1", note: "A later delivery is not counted yet.", window: { ...window, openingAt: "2026-12-19T23:00:00.000000Z", cutoff: "2026-12-20T23:00:00.000000Z" } },
          { ...compared, packageId: "p2", window: { ...window, openingBasis: "first_delivery", openingAt: "2026-12-18T12:00:00.000000Z", cutoff: "2026-12-20T23:30:00.000000Z" } },
          { ...refused, packageId: "p3", window: { ...window, openingBasis: "none", openingAt: null, cutoff: "2026-12-17T10:15:00.000000Z" } },
          { ...refused, packageId: "p4", counted: null, count: null, window: { openingBasis: "none", openingAt: null, cutoff: "2026-12-20T23:30:00.000000Z", openingSessionIds: [], closingSessionIds: [] } },
        ],
      }} />);
    });

    const card = (packageId: string) => container.querySelector(`[data-package-id="${packageId}"]`)!;
    const shown = (packageId: string) => card(packageId).querySelector("[data-package-window]")?.textContent;
    expect(shown("p1")).toBe("Counted 2026-12-19 23:00 UTC to 2026-12-20 23:00 UTC");
    expect(shown("p2")).toBe("No stock at 2026-12-18 12:00 UTC, then counted 2026-12-20 23:30 UTC");
    expect(card("p1").querySelector('[role="note"]')?.textContent).toBe("A later delivery is not counted yet.");
    expect(card("p2").querySelector('[role="note"]')).toBeNull();
    expect(shown("p3")).toBe("Counted 2026-12-17 10:15 UTC, with no earlier count to compare");
    expect(shown("p4")).toBe("Not counted by 2026-12-20 23:30 UTC");
    expect(card("p4").querySelector("dd")?.textContent).toBe("Not counted");
    expect(container.querySelector("header")?.textContent).toContain("Wines counted earlier may be missing.");
    expect(container.querySelector("header")?.textContent).toContain("Each wine is compared between its own two counts.");
  });
});
