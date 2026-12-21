import { describe, expect, it } from "vitest";

import { reconcile } from "@/domains/pilot/reconciliation";
import {
  DEMO_CLOSING_SHIFT_IDS,
  DEMO_CUTOFF_AT,
  DEMO_OPENING_AT,
  buildDemoClosingShiftInput,
  buildDemoClosingShiftWindow,
  buildIncompleteHistoryDemoWindow,
  runScopedReconciliation,
} from "./index";

describe("scoped reconciliation adapter & closing-shift demo", () => {
  it("counts a linked sale and pour exactly once through live reconcile()", () => {
    const input = buildDemoClosingShiftInput();
    // Isolate just the linked sale + pour pair with a matching count of 1,350 ml.
    const isolated = {
      ...input,
      packages: [{
        ...input.packages[0],
        count: { ...input.packages[0].count, sealedPackageCount: 1, openMl: 600 },
      }],
      observations: [input.observations[0]],
      events: [input.events[0]],
      links: [input.links[0]],
    };

    const raw = reconcile(isolated);
    const view = runScopedReconciliation(isolated);
    expect(view.status).toBe("available");
    expect(view.inputSha256).toBe(raw.inputSha256);

    const [pkg] = view.packages;
    expect(pkg.status).toBe("available");
    if (pkg.status !== "available") return;
    // Opening 1,500 ml minus one 150 ml linked sale+pour = 1,350 ml (never 1,200 ml).
    expect(pkg.openingMl).toBe(1500);
    expect(pkg.expected).toBe(1350);
    expect(pkg.physicalMl).toBe(1350);
    expect(pkg.counted).toBe(1350);
    expect(pkg.variance).toBe(0);
    expect(pkg.attributed).toBe(0);
    expect(pkg.unexplained).toBe(0);
    expect(pkg.linkedCount).toBe(1);
    expect(pkg.candidates).toEqual([]);
  });

  it("runs buildDemoClosingShiftWindow() live through reconcile() with unlinked pour, void, and unexplained shortage", () => {
    const demo = buildDemoClosingShiftWindow();
    const direct = reconcile(demo.input);

    expect(demo.isSyntheticDemo).toBe(true);
    expect(demo.scenarioLabel).toContain("Synthetic");
    expect(demo.openingAt).toBe(DEMO_OPENING_AT);
    expect(demo.cutoff).toBe(DEMO_CUTOFF_AT);
    expect(demo.inputSha256).toBe(direct.inputSha256);
    expect(demo.status).toBe("available");

    const [pkg] = demo.packages;
    expect(pkg.status).toBe("available");
    if (pkg.status !== "available") return;

    // 1,500 opening - 150 linked sale = 1,350 expected; 975 counted -> -375 variance
    // -150 unmatched pour + -150 void = -300 attributed -> -75 unexplained shortage
    expect(pkg.expected).toBe(1350);
    expect(pkg.counted).toBe(975);
    expect(pkg.variance).toBe(-375);
    expect(pkg.attributed).toBe(-300);
    expect(pkg.unexplained).toBe(-75);
    expect(pkg.linkedCount).toBe(1);
    expect(pkg.candidates.map((item) => [item.kind, item.attributedMl])).toEqual([
      ["unmatched_pour", -150],
      ["void_or_refund", -150],
    ]);

    const citationIds = new Set(pkg.citations.map((item) => item.id));
    expect(citationIds.has(DEMO_CLOSING_SHIFT_IDS.linkedSaleId)).toBe(true);
    expect(citationIds.has(DEMO_CLOSING_SHIFT_IDS.linkedPourId)).toBe(true);
    expect(citationIds.has(DEMO_CLOSING_SHIFT_IDS.linkId)).toBe(true);
    expect(citationIds.has(DEMO_CLOSING_SHIFT_IDS.unlinkedPourId)).toBe(true);
    expect(citationIds.has(DEMO_CLOSING_SHIFT_IDS.voidObservationId)).toBe(true);
  });

  it("marks packages unavailable when live reconcile() sees ambiguous revisions or incomplete history", () => {
    const ambiguous = buildIncompleteHistoryDemoWindow();
    expect(ambiguous.status).toBe("unavailable");
    expect(ambiguous.exceptions).toHaveLength(1);
    const [ambiguousPkg] = ambiguous.packages;
    expect(ambiguousPkg.status).toBe("unavailable");
    if (ambiguousPkg.status !== "unavailable") return;
    expect(ambiguousPkg.reason).toBe("ambiguous_revision");
    expect(ambiguousPkg.expected).toBeNull();
    expect(ambiguousPkg.attributed).toBeNull();
    expect(ambiguousPkg.unexplained).toBeNull();
    expect(ambiguousPkg.counted).toBe(975);
    expect(ambiguousPkg.citations.length).toBeGreaterThanOrEqual(2);

    const incomplete = runScopedReconciliation(buildDemoClosingShiftInput(), {
      historyIncomplete: true,
      historyReason: "Prior shift cutoff count is missing.",
    });
    expect(incomplete.status).toBe("unavailable");
    expect(incomplete.unavailableReason).toBe("Prior shift cutoff count is missing.");
    expect(incomplete.packages[0].status).toBe("unavailable");
    expect(incomplete.packages[0].expected).toBeNull();
    expect(incomplete.packages[0].counted).toBe(975);
  });
});
