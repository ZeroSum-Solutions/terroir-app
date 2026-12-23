import { beforeEach, expect, it } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { freezePhysicalRequest } from "@/domains/custody/physical-recovery";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import { canonicalServicePayload, createServiceCommand, previewServiceCommand } from "@/domains/custody/physical-command";
import { markRequest, type SentRecord } from "@/domains/custody/service-sent";
import { bottleFormSchema, changeBottleForm, formContradiction, serviceFormMeaningful, type BottleForm } from "@/domains/custody/service-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { createDisposalCommand, createPourCompCommand } from "@/domains/custody/write-off";
import { serviceNamedBottles } from "../named-bottles";
import { entryAwaiting, entryComplete, entryIsRecord, entryMarked, entryMarkStage, entryMatchesCommand, entryRecorded } from "./entry-state";

const blank: BottleForm = { bottle, action: "", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" };
const comp = { reason: "guest" as const, note: "" };
beforeEach(() => localStorage.clear());

it("still reads entries saved before write-offs existed, and counts the new choices as something entered", () => {
  expect(bottleFormSchema.parse(blank)).toEqual(blank); expect(serviceFormMeaningful(blank)).toBe(false);
  expect(serviceFormMeaningful({ ...blank, writeOffReason: "corked" })).toBe(true); expect(serviceFormMeaningful({ ...blank, comp })).toBe(true);
});
it("drops a reason or a comp with the action it belongs to, and leaves no empty keys behind", () => {
  const pour = changeBottleForm({ ...blank, action: "pour", amount: "100" }, { comp });
  expect(changeBottleForm(pour, { amount: "120" }).comp).toEqual(comp); expect(changeBottleForm(pour, { action: "pour" }).comp).toEqual(comp);
  expect(Object.keys(changeBottleForm(pour, { action: "waste" }))).toEqual(Object.keys(blank)); expect(Object.keys(changeBottleForm(pour, { comp: undefined }))).toEqual(Object.keys(blank));
  expect(changeBottleForm({ ...blank, action: "write_off", writeOffReason: "broken" }, { action: "pour" }).writeOffReason).toBeUndefined();
});
it("matches a write-off only with its own reason and note", () => {
  const command = createDisposalCommand(bottle, scope, { operationKey: id(20), kind: "write_off", reason: "other", note: "Label gone" });
  const entry: BottleForm = { ...blank, action: "write_off", writeOffReason: "other", reason: " Label gone " };
  expect(entryMatchesCommand(entry, command)).toBe(true); expect(entryMatchesCommand({ ...entry, reason: "" }, command)).toBe(false);
  expect(entryMatchesCommand({ ...entry, writeOffReason: "broken" }, command)).toBe(false); expect(entryComplete({ ...entry, reason: " " })).toBe(false);
});
const pourRequest = (amountMl = 100, operationKey = id(20)) => ({ version: 1 as const, actorUserId: id(90), scope, operationKey, action: "service" as const, command: createServiceCommand(bottle, scope, { operationKey, kind: "pour", amountMl }) });
const mark = { operationKey: id(40), reason: "guest" as const, note: "Birthday" };
const given: BottleForm = { ...blank, action: "pour", amount: "100", comp: { reason: "guest", note: " Birthday " } };
const sentPour = (change: Partial<SentRecord> = {}): SentRecord => ({ version: 1, savedAt: 1, request: pourRequest(), mark, ...change });
const journal = (status: string, request: object) => ({ status, request }) as unknown as PhysicalJournal;
it("matches a pour given away only with everything that was confirmed with it", () => {
  expect(entryIsRecord(given, sentPour())).toBe(true); expect(entryIsRecord({ ...given, comp: undefined }, sentPour({ mark: undefined }))).toBe(true);
  for (const changed of [{ amount: "101" }, { comp: undefined }, { comp: { reason: "staff" as const, note: "Birthday" } }, { comp: { reason: "guest" as const, note: "Anniversary" } }, { action: "waste" as const },
    { bottle: { ...bottle, stateVersion: bottle.stateVersion + 1 } }, { bottle: { ...bottle, bottleId: id(77) } }]) expect(entryIsRecord({ ...given, ...changed }, sentPour()), JSON.stringify(changed)).toBe(false);
  expect(entryIsRecord(given, sentPour({ mark: undefined }))).toBe(false);
});
it("follows the pour and its mark from the record, not from the entry", () => {
  const { command } = pourRequest(), receipt = { version: 1, kind: "physical_service", ...scope, operationKey: id(20), canonicalPayload: canonicalServicePayload(command), eventId: id(70), postState: previewServiceCommand(command, bottle, scope), replayed: false };
  const comped = (status: string) => journal(status, markRequest(sentPour({ receipt }))!);
  const state = (record: SentRecord, last: PhysicalJournal | null = null) => { const sent = { journal: last, records: [record] }; return [entryAwaiting(given, sent), entryRecorded(given, sent), entryMarkStage(given, sent), entryMarked(given, sent)]; };
  expect(state(sentPour())).toEqual([true, false, "pour-unanswered", false]);
  for (const status of ["stale", "conflict"]) expect(state(sentPour(), journal(status, pourRequest()))[0]).toBe(false);
  expect(state(sentPour(), journal("uncertain", pourRequest()))[0]).toBe(true);
  expect(state(sentPour({ receipt }))).toEqual([false, true, "unsent", false]);
  expect(state(sentPour({ receipt }), comped("uncertain"))).toEqual([false, true, "waiting", false]);
  expect(state(sentPour({ receipt }), comped("conflict"))).toEqual([false, true, "refused", false]);
  expect(state(sentPour({ receipt, outcome: "marked" }))).toEqual([false, true, "closed", true]);
  expect(state(sentPour({ receipt, outcome: "left" }))).toEqual([false, true, "closed", false]);
});
it("never treats an ordinary pour as given away, or a saved entry with a mark as sent without its record", () => {
  const confirmed = { journal: journal("confirmed", pourRequest()), records: [] };
  expect(entryRecorded({ ...given, comp: undefined }, confirmed)).toBe(true); expect(entryMarkStage({ ...given, comp: undefined }, confirmed)).toBeNull();
  expect(entryRecorded(given, confirmed)).toBe(false); expect(entryAwaiting(given, { journal: journal("uncertain", pourRequest()), records: [] })).toBe(false);
});
it("opens an entry from the previous version, and keeps one that says two things for a decision", () => {
  const old = { ...blank, action: "waste", amount: "50", reason: "Spill", comp: { operationKey: id(41), reason: "guest", note: "" } };
  const read = bottleFormSchema.parse(old); expect(read).toEqual(old); expect(serviceFormMeaningful(read)).toBe(true);
  expect(entryComplete(read)).toBe(false); expect(entryMatchesCommand(read, createServiceCommand(bottle, scope, { operationKey: id(20), kind: "waste", amountMl: 50, reason: "Spill" }))).toBe(false);
  const chosen = changeBottleForm(read, { action: "waste" }); expect(chosen.comp).toBeUndefined(); expect(formContradiction(chosen)).toBeNull();
});
it("keeps naming the bottle of a write-off or a comp, so a finished bottle still loads", () => {
  const workspace = { actorUserId: id(90), scope } as StockWorkspace, base = { version: 1 as const, actorUserId: id(90), scope, operationKey: id(20) };
  const after = { ...bottle, remainingMl: bottle.remainingMl - 100, stateVersion: bottle.stateVersion + 1 };
  for (const request of [{ ...base, action: "write_off", command: createDisposalCommand(bottle, scope, { operationKey: id(20), kind: "write_off", reason: "broken", note: null }) },
    { ...base, action: "comp", command: createPourCompCommand({ eventId: id(21), bottleId: bottle.bottleId, kind: "pour", before: bottle, after }, scope, { operationKey: id(20), reason: "guest", note: null }) }]) {
    localStorage.clear(); expect(freezePhysicalRequest(localStorage, "service", request, null).ok).toBe(true); expect(serviceNamedBottles(workspace)).toEqual([bottle.bottleId]);
  }
});
