import { describe, expect, it } from "vitest";
import { candidate, id, scope } from "@/domains/pilot/advice/fixtures.test-helper";
import { availableCandidates, searchStock, selectedCandidates, shortlistContext, consentBinding } from "./shortlist";

const searchCandidates = (...args: Parameters<typeof searchStock>) => searchStock(...args).visible;

describe("explicit authorized stock shortlist", () => {
  const stock = Array.from({ length: 9 }, (_, i) => ({ ...candidate, packageId: id(20 + i), wineName: `Wine ${i + 1}`, evidence: candidate.evidence.map(e => ({ ...e, packageId: id(20 + i), assertionId: id(40 + i) })) }));
  it("searches all formats including the ninth and never manufactures sourced traits", () => {
    expect(availableCandidates(stock)).toHaveLength(9);
    expect(searchCandidates(stock, "wine 9", "all", "pairing").map(c => c.packageId)).toEqual([id(28)]);
    expect(searchCandidates([{ ...candidate, producerName: "Château", evidence: [] }], "chateau 750", "all", "pairing")).toHaveLength(1);
    expect(searchCandidates([{ ...candidate, evidence: [] }], "Syrah", "all", "pairing")).toEqual([]);
    expect(searchCandidates(stock, "", "ready", "pairing")).toHaveLength(9);
    expect(searchCandidates([{ ...candidate, evidence: [] }], "", "missing_evidence", "pairing")).toHaveLength(1);
    const conflict = { ...candidate, evidence: [...candidate.evidence, { ...candidate.evidence[0], assertionId: id(80), facts: { ...candidate.evidence[0].facts, body: "light" as const } }] };
    expect(searchCandidates([conflict], "", "conflicting_evidence", "pairing")).toEqual([conflict]);
  });
  it("preserves chosen order/dated assertions and rejects missing, duplicate, out-of-stock or over-limit choices", () => {
    expect(shortlistContext(selectedCandidates(stock, [id(28), id(20)])!)).toEqual([
      { packageId: id(28), assertionIds: [id(48)], labelBinding: JSON.stringify([stock[8].producerName,stock[8].wineName,stock[8].vintageKind,stock[8].vintageYear,stock[8].volumeMl,"bottle"]) }, { packageId: id(20), assertionIds: [id(40)], labelBinding: JSON.stringify([stock[0].producerName,stock[0].wineName,stock[0].vintageKind,stock[0].vintageYear,stock[0].volumeMl,"bottle"]) },
    ]);
    expect(selectedCandidates(stock, [])).toEqual([]);
    expect(selectedCandidates(stock, stock.map(c => c.packageId))).toBeNull();
    expect(selectedCandidates(stock, [id(20), id(20)])).toBeNull();
    expect(selectedCandidates(stock, [id(99)])).toBeNull();
    expect(selectedCandidates([{ ...candidate, sealedPackages: 0, openBottles: 0 }], [candidate.packageId])).toBeNull();
  });
  it("binds consent to exact input/scope/labels/dated facts even when package and assertion IDs remain the same", () => {
    const original = consentBinding(scope, "pairing", "Dinner", [candidate]);
    expect(consentBinding(scope, "pairing", "Dinner", [{ ...candidate, evidence: candidate.evidence.map(e => ({ ...e, facts: { ...e.facts, body: "light" } })) }])).not.toBe(original);
    expect(consentBinding(scope, "occasion", "Dinner", [candidate])).not.toBe(original);
    expect(consentBinding(scope, "pairing", "Another meal", [candidate])).not.toBe(original);
    expect(consentBinding({ ...scope, actorUserId: id(99) }, "pairing", "Dinner", [candidate])).not.toBe(original);
    expect(consentBinding(scope, "pairing", "Dinner", [{ ...candidate, wineName: "Changed" }])).not.toBe(original);
    expect(consentBinding(scope, "pairing", "Dinner", [{ ...candidate, packageKind: "can" }])).not.toBe(original);
    expect(shortlistContext([{ ...candidate, packageKind: "can" }])[0].labelBinding).not.toBe(shortlistContext([{ ...candidate, packageKind: "bottle" }])[0].labelBinding);
  });
  it("reads a search against all stock, so a filter never makes a stocked wine sound absent", () => {
    const fred = { ...candidate, packageId: id(60), wineName: "Fred", evidence: [] }, chablis = { ...candidate, packageId: id(61), wineName: "Chablis" };
    const ready = searchStock([fred, chablis], "fred red", "ready", "pairing").search!;
    expect(ready.notUsed).toEqual([]);
    expect([...ready.matches, ...ready.leftOut].map(w => w.packageId)).not.toContain(id(60));
    expect(searchStock([fred, chablis], "fred", "ready", "pairing")).toMatchObject({ visible: [], nearest: [], hidden: 1, search: { notUsed: [], matches: [] } });
    expect(searchStock([fred, chablis], "fred", "missing_evidence", "pairing").visible.map(w => w.packageId)).toEqual([id(60)]);
    expect(searchStock([fred, chablis], "zzyzx", "ready", "pairing").search!.notUsed).toEqual(["zzyzx"]);
  });
});
