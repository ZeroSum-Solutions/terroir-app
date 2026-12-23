import { z } from "zod";
import { collectionIdSchema, type CollectionCommand, type CollectionRequest } from "@/domains/pilot/collection/contract";
import { readVintage, type CollectionFormDraft, type CollectionStep } from "./collection-form-check";

/**
 * The saved collection form. Each step holds one entry with its own id, and that id is the key the entry is sent under.
 * The database keeps one record for one key, so an entry can't be recorded twice, whichever window sends it.
 * Once an entry is recorded or refused, the next one’s id follows from its id, so every window gets the same one.
 * Only clearing the form by hand makes new random ids.
 */
const STEPS = ["identity", "location", "add"] as const satisfies readonly CollectionStep[];
const MAX_RECORDED = 50;
const fields = { producer: z.string(), wine: z.string(), vintage: z.string(), volume: z.string(), source: z.string(), consent: z.boolean(), locationName: z.string(), parent: z.string(), locationKind: z.enum(["personal_cellar", "room", "bin"]), packageId: z.string(), count: z.string(), addLocation: z.string() };
const recordedSchema = z.strictObject({ id: collectionIdSchema, values: z.string() });
const formSchema = z.strictObject({ ...fields, entries: z.strictObject({ identity: collectionIdSchema, location: collectionIdSchema, add: collectionIdSchema }), recorded: z.array(recordedSchema) });
/** How the form was saved before entries had ids. */
const earlierFormSchema = z.strictObject({ ...fields, lastConfirmedKey: z.string() });
export type CollectionForm = z.infer<typeof formSchema>;
/** An entry that is recorded, with the values it was recorded with. Other windows may still be showing it. */
export type RecordedEntry = z.infer<typeof recordedSchema>;

const BLANK: CollectionFormDraft = { producer: "", wine: "", vintage: "", volume: "750", source: "", consent: false, locationName: "", parent: "", locationKind: "personal_cellar", packageId: "", count: "1", addLocation: "" };
const STEP_BLANK = {
  identity: { producer: "", wine: "", vintage: "", volume: "750" }, location: { locationName: "", parent: "" }, add: { packageId: "", count: "1", addLocation: "" },
} as const satisfies Record<CollectionStep, Partial<CollectionFormDraft>>;
export const FORM_FIELDS = Object.keys(BLANK) as (keyof CollectionFormDraft)[];

/** An empty form of new entries. */
export function blankForm(): Omit<CollectionForm, "recorded"> {
  return { ...BLANK, entries: { identity: crypto.randomUUID(), location: crypto.randomUUID(), add: crypto.randomUUID() } };
}
/** The id after this one: its last 12 hex digits plus one. */
export function nextEntryId(id: string): string {
  return id.slice(0, 24) + ((parseInt(id.slice(24), 16) + 1) % 2 ** 48).toString(16).padStart(12, "0");
}
export const sameValues = (a: CollectionFormDraft, b: CollectionFormDraft) => FORM_FIELDS.every(name => a[name] === b[name]);

/** What one step says, in the terms it is recorded in, so spaces and the like don't count as a change. */
function stepValues(step: CollectionStep, form: CollectionFormDraft): string {
  if (step === "identity") { const vintage = readVintage(form.vintage); return JSON.stringify([form.producer.trim(), form.wine.trim(), vintage?.vintageKind ?? form.vintage, vintage?.vintageYear ?? null, Number(form.volume)]); }
  if (step === "location") return JSON.stringify([form.locationName.trim(), form.locationKind, form.locationKind === "personal_cellar" ? null : form.parent]);
  return JSON.stringify([form.packageId, Number(form.count), form.addLocation]);
}
function commandValues(command: CollectionCommand): string | null {
  if (command.kind === "identity") return JSON.stringify([command.producerName, command.wineName, command.vintageKind, command.vintageYear, command.volumeMl]);
  if (command.kind === "location") return JSON.stringify([command.name, command.locationKind, command.parentLocationId]);
  return command.kind === "add" ? JSON.stringify([command.packageId, command.packageCount, command.locationId]) : null;
}
const isBlank = (step: CollectionStep, form: CollectionFormDraft) => stepValues(step, form) === stepValues(step, { ...form, ...STEP_BLANK[step] });
/** Nothing is typed that leaving would lose. */
export const isEmpty = (form: CollectionFormDraft) => sameValues(form, BLANK);
export function recordedEntry(request: CollectionRequest): RecordedEntry | null {
  const values = commandValues(request.command);
  return values === null ? null : { id: request.operationKey, values };
}
export function mergeRecorded(...lists: RecordedEntry[][]): RecordedEntry[] {
  return [...new Map(lists.flat().map(entry => [entry.id, entry])).values()].slice(-MAX_RECORDED);
}

/** Reads a saved form. `last` is the last change sent from this device: a form without ids may hold exactly that entry. */
function readForm(raw: string, last: () => CollectionRequest | null): { form: CollectionForm; earlier: boolean } {
  const value: unknown = JSON.parse(raw), current = formSchema.safeParse(value);
  if (current.success) return { form: current.data, earlier: false };
  const { lastConfirmedKey, ...draft } = earlierFormSchema.parse(value);
  const form: CollectionForm = { ...blankForm(), ...draft, recorded: [] }, sent = last();
  if (!sent || sent.operationKey === lastConfirmedKey) return { form, earlier: true };
  const { command } = sent, step = STEPS.find(name => name === command.kind);
  const sameSource = !("sourceRef" in command) || command.sourceRef === draft.source.trim() && draft.consent;
  if (step && sameSource && stepValues(step, form) === commandValues(command)) form.entries[step] = sent.operationKey;
  return { form, earlier: true };
}
/**
 * Reads a saved form. One without ids is written back with its ids at once, so a second window reads the same ids.
 * `kept` is false when that couldn't be done: other windows can't know the ids then, so nothing may be sent under them.
 */
export function readSavedForm(storage: Pick<Storage, "getItem" | "setItem">, key: string, raw: string, last: () => CollectionRequest | null): { raw: string; form: CollectionForm; kept: boolean } {
  for (;;) {
    const { form, earlier } = readForm(raw, last);
    if (!earlier) return { raw, form, kept: true };
    const next = JSON.stringify(form);
    let now: string | null;
    try {
      now = storage.getItem(key);
      if (now === raw) { storage.setItem(key, next); now = storage.getItem(key); }
    } catch { return { raw, form, kept: false }; }
    if (now === next) return { raw: next, form, kept: true };
    if (now === null || now === raw) return { raw, form, kept: false };
    raw = now; // Another window saved in between. Its form counts.
  }
}

/**
 * Takes recorded entries out of a form. Values changed since an entry was recorded stay, as an entry of their own.
 * A refused entry keeps its values too, under the next id.
 */
export function withoutRecorded(form: CollectionForm, recorded: RecordedEntry[], refused: string[] = []): { form: CollectionForm; cleared: boolean; kept: boolean } {
  let next: CollectionForm = { ...form, recorded }, cleared = false, kept = false;
  for (const step of STEPS) {
    const values = stepValues(step, form);
    let id = form.entries[step], met = false, same = false;
    for (let entry; (entry = recorded.find(item => item.id === id)) || refused.includes(id); id = nextEntryId(id)) {
      if (entry) { met = true; same ||= entry.values === values; }
    }
    if (same) cleared = true; else if (met && !isBlank(step, form)) kept = true;
    next = { ...next, ...(same ? STEP_BLANK[step] : {}), entries: { ...next.entries, [step]: id } };
  }
  return { form: next, cleared, kept };
}
/** True when `id` follows from `earlier`: the entry under `earlier` was recorded or refused. */
const isLater = (id: string, earlier: string) => id.slice(0, 24) === earlier.slice(0, 24) && id > earlier;
/**
 * Entries this window still shows that the saved form has gone past, even when the list of recorded ones no longer says so.
 * A refused entry keeps its values in the saved form, so it isn't one of them unless they were changed there.
 */
export function passedEntries(before: CollectionForm, saved: CollectionForm): RecordedEntry[] {
  return STEPS.filter(step => isLater(saved.entries[step], before.entries[step]) && stepValues(step, saved) !== stepValues(step, before))
    .map(step => ({ id: before.entries[step], values: stepValues(step, before) }));
}
/** Moves this window's entries on to the saved form's ids where those follow from its own. */
export function catchUpEntries(mine: CollectionForm, saved: CollectionForm): CollectionForm {
  const entries = { ...mine.entries };
  for (const step of STEPS) if (isLater(saved.entries[step], entries[step])) entries[step] = saved.entries[step];
  return { ...mine, entries };
}
/**
 * Saves a form over `raw`. Recorded entries only help windows that are behind, so when the device is short of room fewer
 * are kept, down to the newest one and then none: the ids still tell which entries are past. Gives null when it isn't saved.
 */
export function writeSavedForm(storage: Pick<Storage, "getItem" | "setItem">, key: string, raw: string | null, form: CollectionForm): { raw: string; form: CollectionForm } | null {
  for (let count = form.recorded.length; ; count = Math.floor(count / 2)) {
    const smaller = { ...form, recorded: count ? form.recorded.slice(-count) : [] }, next = JSON.stringify(smaller);
    try {
      if (next !== raw) { storage.setItem(key, next); if (storage.getItem(key) !== next) return null; }
      return { raw: next, form: smaller };
    } catch { if (!count) return null; }
  }
}
/** This window's form on top of a saved one with the same values: an entry only this window started keeps its id. */
export function takeEntries(mine: CollectionForm, before: CollectionForm, saved: CollectionForm): CollectionForm {
  const entries = { ...saved.entries };
  for (const step of STEPS) if (mine.entries[step] !== before.entries[step]) entries[step] = mine.entries[step];
  return { ...mine, entries };
}
