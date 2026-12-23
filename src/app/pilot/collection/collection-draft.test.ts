import { describe, expect, it } from "vitest";
import { collectionRequestSchema } from "@/domains/pilot/collection/contract";
import { blankForm, recordedEntry, withoutRecorded, type CollectionForm } from "./collection-draft";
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
