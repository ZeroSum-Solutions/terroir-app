import { MAX_COLLECTION_TEXT_LENGTH, type CollectionCommand, type CollectionWorkspace } from "@/domains/pilot/collection/contract";

export type CollectionStep = "identity" | "location" | "add";
export type CollectionFormDraft = {
  producer: string; wine: string; vintage: string; volume: string; source: string; consent: boolean;
  locationName: string; parent: string; locationKind: "personal_cellar" | "room" | "bin";
  packageId: string; count: string; addLocation: string;
};
/** In the order they appear on screen, so the first problem is the one nearest the top. */
export const CHECKED_FIELDS = ["consent", "source", "producer", "wine", "vintage", "volume", "locationName", "parent", "packageId", "count", "addLocation"] as const;
export type CheckedField = (typeof CHECKED_FIELDS)[number];
export type FieldProblems = Partial<Record<CheckedField, string>>;

const MAX_SOURCE_LENGTH = 400;

/** A whole number written in digits and inside the limits, or null. */
function wholeNumber(value: string, min: number, max: number): number | null {
  const text = value.trim();
  if (!/^\d{1,9}$/.test(text)) return null;
  const number = Number(text);
  return number >= min && number <= max ? number : null;
}
function textProblem(value: string, missing: string, max = MAX_COLLECTION_TEXT_LENGTH): string | undefined {
  const length = value.trim().length;
  return length === 0 ? missing : length > max ? `Use ${max} characters or fewer.` : undefined;
}
type Vintage = { vintageKind: "unknown" | "non_vintage"; vintageYear: null } | { vintageKind: "year"; vintageYear: number };
function readVintage(value: string): Vintage | null {
  const text = value.trim();
  if (text === "") return { vintageKind: "unknown", vintageYear: null };
  if (/^nv$/i.test(text)) return { vintageKind: "non_vintage", vintageYear: null };
  const year = /^\d{4}$/.test(text) ? wholeNumber(text, 1800, 2200) : null;
  return year === null ? null : { vintageKind: "year", vintageYear: year };
}

/** Checks one step's fields. Gives either the exact change to send or the problem to show beside each field. */
export function checkCollectionStep(step: CollectionStep, draft: CollectionFormDraft, data: Pick<CollectionWorkspace, "identities">, placeAvailable: (id: string) => boolean):
  { command: CollectionCommand } | { problems: FieldProblems } {
  const problems: FieldProblems = {};
  const note = (field: CheckedField, problem: string | undefined) => { if (problem) problems[field] = problem; };
  if (step !== "location") {
    note("consent", draft.consent ? undefined : "Tick this box to agree before saving.");
    note("source", textProblem(draft.source, "Say where these details came from, such as the label.", MAX_SOURCE_LENGTH));
  }
  const consent = { sourceRef: draft.source, consent: true, consentVersion: "collection-v1" } as const;

  if (step === "identity") {
    const vintage = readVintage(draft.vintage), volumeMl = wholeNumber(draft.volume, 50, 30000);
    note("producer", textProblem(draft.producer, "Enter the producer."));
    note("wine", textProblem(draft.wine, "Enter the wine’s name."));
    if (!vintage) note("vintage", "Enter a year from 1800 to 2200, NV, or leave this empty.");
    if (volumeMl === null) note("volume", "Enter whole ml from 50 to 30000.");
    if (!vintage || volumeMl === null || Object.keys(problems).length) return { problems };
    return { command: { version: 1, kind: "identity", producerName: draft.producer, wineName: draft.wine, ...vintage, volumeMl, rights: "owner-created", ...consent } };
  }
  if (step === "location") {
    const inside = draft.locationKind !== "personal_cellar";
    note("locationName", textProblem(draft.locationName, "Enter a name for this place."));
    if (inside && !(draft.parent && placeAvailable(draft.parent))) note("parent", "Choose the place this is in.");
    if (Object.keys(problems).length) return { problems };
    return { command: { version: 1, kind: "location", name: draft.locationName, locationKind: draft.locationKind, parentLocationId: inside ? draft.parent : null } };
  }
  const packageCount = wholeNumber(draft.count, 1, 100);
  if (!data.identities.some(identity => identity.package_id === draft.packageId)) note("packageId", "Choose a saved wine.");
  if (packageCount === null) note("count", "Enter a whole number of bottles from 1 to 100.");
  if (!(draft.addLocation && placeAvailable(draft.addLocation))) note("addLocation", "Choose where the bottles are.");
  if (packageCount === null || Object.keys(problems).length) return { problems };
  return { command: { version: 1, kind: "add", packageId: draft.packageId, packageCount, locationId: draft.addLocation, ...consent } };
}

/** Whether the form still holds what this change recorded, so clearing it can't lose something typed since. */
export function holdsRecorded(command: CollectionCommand, draft: CollectionFormDraft): boolean {
  const same = (typed: string, recorded: string) => typed.trim() === recorded.trim();
  if (command.kind === "identity") {
    const vintage = readVintage(draft.vintage);
    return same(draft.producer, command.producerName) && same(draft.wine, command.wineName) && Number(draft.volume) === command.volumeMl
      && vintage?.vintageKind === command.vintageKind && vintage.vintageYear === command.vintageYear;
  }
  if (command.kind === "location") return same(draft.locationName, command.name) && draft.locationKind === command.locationKind
    && (command.parentLocationId === null || draft.parent === command.parentLocationId);
  return command.kind === "add" && draft.packageId === command.packageId && Number(draft.count) === command.packageCount && draft.addLocation === command.locationId;
}

/** Whether the form still gives the source and agreement this change was sent with. A place is recorded without them. */
export function holdsTerms(command: CollectionCommand, draft: CollectionFormDraft): boolean {
  return !("sourceRef" in command) || draft.consent && draft.source.trim() === command.sourceRef.trim();
}
