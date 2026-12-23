import { describe, expect, it } from "vitest";
import { collectionCommandSchema } from "@/domains/pilot/collection/contract";
import { choiceNames, choiceTails, vintageWords } from "./choice-names";
import { checkCollectionStep, type CollectionFormDraft, type CollectionStep } from "./collection-form-check";

const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const wine = { package_id: id(8), wine_id: id(9), producer_name: "Private Grower", wine_name: "Private Cuvée", vintage_kind: "year" as const, vintage_year: 2021, volume_ml: 750 };
const complete: CollectionFormDraft = { producer: "Grower", wine: "Cuvée", vintage: "2019", volume: "750", source: "Label", consent: true,
  locationName: "Rack", parent: id(6), locationKind: "bin", packageId: id(8), count: "2", addLocation: id(6) };
const check = (step: CollectionStep, patch: Partial<CollectionFormDraft> = {}) => checkCollectionStep(step, { ...complete, ...patch }, { identities: [wine] }, place => place === id(6));

describe("collection form checks", () => {
  it.each(["identity", "location", "add"] as const)("turns a complete %s step into a change the contract accepts", step => {
    const checked = check(step);
    expect("command" in checked && collectionCommandSchema.safeParse(checked.command).success).toBe(true);
  });
  it.each([
    ["nv", "non_vintage", null], [" Nv ", "non_vintage", null], ["NV", "non_vintage", null],
    ["", "unknown", null], ["  ", "unknown", null], [" 2019 ", "year", 2019],
  ])("reads the vintage %j as %s", (vintage, vintageKind, vintageYear) => {
    expect(check("identity", { vintage })).toMatchObject({ command: { vintageKind, vintageYear } });
  });
  it.each(["n.v.", "unknown", "19", "1799", "2201", "20199", "2e3", "2019.0"])("keeps the vintage %j at its own field", vintage => {
    const checked = check("identity", { vintage });
    expect("problems" in checked && Object.keys(checked.problems)).toEqual(["vintage"]);
  });
  it.each([
    ["identity", { producer: " " }, "producer"], ["identity", { wine: "" }, "wine"], ["identity", { volume: "49" }, "volume"], ["identity", { volume: "7.5" }, "volume"],
    ["identity", { volume: "30001" }, "volume"], ["identity", { source: "" }, "source"], ["identity", { consent: false }, "consent"], ["identity", { producer: "x".repeat(201) }, "producer"],
    ["location", { locationName: "" }, "locationName"], ["location", { parent: "" }, "parent"], ["location", { parent: id(7) }, "parent"],
    ["add", { packageId: "" }, "packageId"], ["add", { packageId: id(99) }, "packageId"], ["add", { count: "0" }, "count"], ["add", { count: "101" }, "count"],
    ["add", { addLocation: "" }, "addLocation"], ["add", { addLocation: id(7) }, "addLocation"], ["add", { consent: false }, "consent"], ["add", { source: "x".repeat(401) }, "source"],
  ] satisfies [CollectionStep, Partial<CollectionFormDraft>, string][])("in the %s step flags %j at %s only", (step, patch, field) => {
    const checked = check(step, patch);
    expect("problems" in checked && Object.keys(checked.problems)).toEqual([field]);
  });
  it("does not ask a place for consent, a source or, for a cellar, a parent", () => {
    expect(check("location", { consent: false, source: "", parent: "", locationKind: "personal_cellar" })).toMatchObject({ command: { parentLocationId: null } });
  });
});

describe("choice names", () => {
  it("shows an ID ending only for matching names, long enough to differ", () => {
    const first = "11111111-0000-0000-0000-000000000001", second = "22222222-0000-0000-0000-000000000001";
    const choices = [{ id: first, name: "Rack" }, { id: second, name: "Rack" }, { id: id(3), name: "Cellar" }];
    const name = choiceNames(choices), tail = choiceTails(choices);
    expect(name(id(3))).toBe("Cellar");
    expect(tail(id(3))).toBe("");
    expect(name(first)).toMatch(/^Rack · …/);
    expect(name(first)).not.toBe(name(second));
    expect(choiceNames([{ id: id(1), name: "Rack" }, { id: id(2), name: "Rack" }])(id(2))).toBe("Rack · …00000002");
  });
  it("says the vintage in words", () => {
    expect(vintageWords(wine)).toBe("2021");
    expect(vintageWords({ vintage_kind: "non_vintage", vintage_year: null })).toBe("NV");
    expect(vintageWords({ vintage_kind: "unknown", vintage_year: null })).toBe("Vintage unknown");
  });
  it("stops a tab or other control character in the source before anything is sent", () => {
    for (const source of ["Invoice\t42", "Invoice\n42", "Invoice\u007f42", "Invoice\u008542"]) {
      const checked = check("add", { source });
      expect("problems" in checked && Object.keys(checked.problems)).toEqual(["source"]);
    }
  });
});
