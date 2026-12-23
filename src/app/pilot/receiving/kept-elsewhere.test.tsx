import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { deliveryCandidate, deliveryId, reviewedDelivery } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { ListKeptElsewhere } from "./kept-elsewhere";

const list = (patch: Partial<DeliveryRow> = {}) => { const draft = reviewedDelivery(); return { ...draft, rows: [{ ...draft.rows[0], ...patch }] }; };
const shown = (patch: Partial<DeliveryRow>) => renderToStaticMarkup(<ListKeptElsewhere saved={list()} mine={list(patch)} disabled={false} onKeep={() => {}} />);

describe("two versions of one delivery list", () => {
  it("shows a vintage, a package and a reason that differ", () => {
    expect(shown({ candidate: { ...deliveryCandidate, vintageKind: "year", vintageYear: 1999 } })).toContain("1999");
    expect(shown({ candidate: { ...deliveryCandidate, packageKind: "can" } })).toContain("ml can");
    expect(shown({ disposition: "substitution" })).toContain("substituted");
  });
  it("says so when the same words stand for two catalog entries", () => {
    expect(shown({ candidate: { ...deliveryCandidate, packageId: deliveryId(77) } })).toContain("different catalog entries");
    expect(shown({})).toContain("Every row says the same");
  });
});
