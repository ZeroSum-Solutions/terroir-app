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
});
