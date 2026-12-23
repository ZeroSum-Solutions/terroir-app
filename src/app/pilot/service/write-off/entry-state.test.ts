import { beforeEach, expect, it } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { freezePhysicalRequest } from "@/domains/custody/physical-recovery";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import { bottleFormSchema, changeBottleForm, serviceFormMeaningful, type BottleForm } from "@/domains/custody/service-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { createDisposalCommand, createPourCompCommand } from "@/domains/custody/write-off";
import { serviceNamedBottles } from "../named-bottles";
import { compStage, compUnsettled, entryComplete, entryMatchesCommand, entryRecorded } from "./entry-state";

const blank: BottleForm = { bottle, action: "", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" };
const comp = { operationKey: id(40), reason: "guest" as const, note: "" };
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
it("counts a pour as recorded from the moment its mark is the last request, whatever became of the mark", () => {
  const entry: BottleForm = { ...blank, action: "pour", amount: "100", comp };
  const journal = (status: string, operationKey = comp.operationKey) => ({ status, request: { action: "comp", operationKey } }) as unknown as PhysicalJournal;
  expect(compStage(entry, null)).toBe("with-pour"); expect(entryRecorded(entry, null)).toBe(false);
  for (const [status, stage] of [["prepared", "waiting"], ["uncertain", "waiting"], ["stale", "refused"], ["conflict", "refused"], ["confirmed", "saved"]]) {
    expect(compStage(entry, journal(status))).toBe(stage); expect(entryRecorded(entry, journal(status))).toBe(true); expect(compUnsettled(entry, journal(status))).toBe(stage !== "saved");
  }
  expect(entryRecorded(entry, journal("confirmed", id(41)))).toBe(false);
});
it("keeps naming the bottle of a write-off or a comp, so a finished bottle still loads", () => {
  const workspace = { actorUserId: id(90), scope } as StockWorkspace, base = { version: 1 as const, actorUserId: id(90), scope, operationKey: id(20) };
  const after = { ...bottle, remainingMl: bottle.remainingMl - 100, stateVersion: bottle.stateVersion + 1 };
  for (const request of [{ ...base, action: "write_off", command: createDisposalCommand(bottle, scope, { operationKey: id(20), kind: "write_off", reason: "broken", note: null }) },
    { ...base, action: "comp", command: createPourCompCommand({ eventId: id(21), bottleId: bottle.bottleId, kind: "pour", before: bottle, after }, scope, { operationKey: id(20), reason: "guest", note: null }) }]) {
    localStorage.clear(); expect(freezePhysicalRequest(localStorage, "service", request, null).ok).toBe(true); expect(serviceNamedBottles(workspace)).toEqual([bottle.bottleId]);
  }
});
