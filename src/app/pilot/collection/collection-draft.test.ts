import { describe, expect, it, vi } from "vitest";
import { collectionIdSchema, collectionRequestSchema } from "@/domains/pilot/collection/contract";
import { blankForm, nextEntryId, readSavedForm, recordedEntry, withoutRecorded, type CollectionForm } from "./collection-draft";
import { checkCollectionStep, type CollectionStep } from "./collection-form-check";

const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const data = { identities: [{ package_id: id(8), wine_id: id(9), producer_name: "Grower", wine_name: "Cuvée", vintage_kind: "unknown" as const, vintage_year: null, volume_ml: 750 }] };
/** Sends a step the way the screen does, then takes the recorded entry out of the form it was sent from. */
function record(step: CollectionStep, values: Partial<CollectionForm>) {
  const form: CollectionForm = { ...blankForm(), recorded: [], source: "  Back label ", consent: true, ...values };
  const checked = checkCollectionStep(step, form, data, () => true);
  if ("problems" in checked) throw new Error(JSON.stringify(checked.problems));
  const request = collectionRequestSchema.parse({ version: 1, actorUserId: id(1), scope: { tenantId: id(3), actorId: id(2) }, operationKey: form.entries[step], command: checked.command });
  return { form, result: withoutRecorded(form, [recordedEntry(request)!]) };
}

describe("a recorded entry is recognised however its values were typed", () => {
  it.each<[string, CollectionStep, Partial<CollectionForm>]>([
    ["spaces and a leading zero", "identity", { producer: "  Le  Grower ", wine: "\u00a0Cuvée  Une\t", vintage: " 2021 ", volume: " 0750 " }],
    ["no vintage", "identity", { producer: "Grower", wine: "Cuvée", vintage: "  ", volume: "750" }],
    ["NV in small letters", "identity", { producer: "Grower", wine: "Cuvée", vintage: " nv ", volume: "1500" }],
    ["a cellar", "location", { locationName: "  Cool  room ", locationKind: "personal_cellar" }],
    ["a cellar with a place still chosen from before", "location", { locationName: "Cool room", locationKind: "personal_cellar", parent: id(6) }],
    ["a room", "location", { locationName: "Back room ", locationKind: "room", parent: id(6) }],
    ["a bin", "location", { locationName: " Bin 7", locationKind: "bin", parent: id(6) }],
    ["bottles with a leading zero", "add", { packageId: id(8), count: " 02 ", addLocation: id(6) }],
  ])("%s", (_name, step, values) => {
    const { form, result } = record(step, values);
    expect(result).toMatchObject({ cleared: true, kept: false });
    expect(result.form.entries[step]).not.toBe(form.entries[step]);
    expect(checkCollectionStep(step, result.form, data, () => true)).toHaveProperty("problems");
  });
});

describe("the next entry's id", () => {
  it.each([["000000000009", "00000000000a"], ["00000000000f", "000000000010"], ["0123456789ff", "012345678a00"], ["ffffffffffff", "000000000000"]])("after …%s is …%s", (from, to) => {
    const start = "3f2504e0-4f89-41d3-9a0c-";
    expect(nextEntryId(start + from)).toBe(start + to); expect(collectionIdSchema.safeParse(nextEntryId(start + from)).success).toBe(true);
  });

  it("skips every entry that is recorded or refused, and compares what is typed with each", () => {
    const form: CollectionForm = { ...blankForm(), recorded: [], packageId: id(8), count: "3", addLocation: id(6) }, first = form.entries.add, second = nextEntryId(first), third = nextEntryId(second);
    const values = (count: number) => JSON.stringify([id(8), count, id(6)]);
    expect(withoutRecorded(form, [{ id: first, values: values(2) }])).toMatchObject({ kept: true, cleared: false, form: { count: "3", entries: { add: second } } });
    expect(withoutRecorded(form, [{ id: first, values: values(2) }, { id: second, values: values(3) }])).toMatchObject({ kept: false, cleared: true, form: { count: "1", entries: { add: third } } });
    expect(withoutRecorded(form, [{ id: second, values: values(2) }], [first])).toMatchObject({ kept: true, form: { count: "3", entries: { add: third } } });
    expect(withoutRecorded(form, [], [first])).toMatchObject({ kept: false, cleared: false, form: { count: "3", entries: { add: second } } });
  });
});

describe("a form saved before entries had ids", () => {
  const earlier = JSON.stringify({ producer: "", wine: "", vintage: "", volume: "750", source: "", consent: false, locationName: "Rack", parent: "", locationKind: "personal_cellar", packageId: "", count: "1", addLocation: "", lastConfirmedKey: "" });
  const none = () => null;

  it("takes the ids another window wrote first", () => {
    const theirs = JSON.stringify({ ...blankForm(), locationName: "Rack", recorded: [] }), setItem = vi.fn();
    expect(readSavedForm({ getItem: () => theirs, setItem }, "form", earlier, none)).toEqual({ raw: theirs, form: JSON.parse(theirs), kept: true });
    expect(setItem).not.toHaveBeenCalled();
  });

  it("is not kept when the device didn't really store it", () => {
    expect(readSavedForm({ getItem: () => earlier, setItem: () => { throw new Error("full"); } }, "form", earlier, none)).toMatchObject({ raw: earlier, kept: false });
    expect(readSavedForm({ getItem: () => earlier, setItem: () => {} }, "form", earlier, none)).toMatchObject({ raw: earlier, kept: false });
  });
});
