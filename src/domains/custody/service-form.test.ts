import { describe, expect, it } from "vitest";
import { bottle, secondBottle, id, scope } from "./fixtures.test-helper";
import { readServiceForm, saveServiceForm, type ServiceForm } from "./service-form";
import { freshCountForm, readCountForm, saveCountForm } from "./count-form";

function store() { const values = new Map<string, string>(); return { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } }; }
describe("scope-bound editable forms", () => {
  it("restores two same-wine bottle drafts without rebasing their original snapshots", () => {
    const saved = store();
    const form: ServiceForm = { version: 1, actorUserId: id(90), scope, selectedId: secondBottle.bottleId,
      forms: Object.fromEntries([bottle, secondBottle].map((snapshot) => [snapshot.bottleId, {
        bottle: snapshot, action: "pour" as const, amount: "125", reason: "", sameBottlePresent: false, preservationMethod: "none" as const }])) };
    expect(saveServiceForm(saved, form)).toBe(true);
    expect(readServiceForm(saved, id(90), scope)).toEqual(form);
    expect(readServiceForm(saved, id(91), scope)).toBeNull();
    expect(readServiceForm(saved, id(90), { ...scope, venueId: id(99) })).toBeNull();
    expect(saveServiceForm(saved, { ...form, forms: { [bottle.bottleId]: { ...form.forms[bottle.bottleId], bottle: { ...bottle, venueId: id(99) } } } })).toBe(false);
  });
  it("retains count cutoff, posting version and unfinished raw input across reload", () => {
    const saved = store();
    const session = { version: 1 as const, kind: "count_session" as const, sessionId: id(20), operationKey: id(21),
      cutoff: "2026-10-11T23:00:00Z", scope, bottles: [bottle], lots: [{ lotId: id(30), custodyLocationId: id(31), packageCount: 6, postingVersion: 2 }] };
    const form = freshCountForm(id(90), session); form.openTargets[bottle.bottleId] = ""; form.sealedTargets[`${id(30)}:${id(31)}`] = "5";
    expect(saveCountForm(saved, form)).toBe(true);
    expect(readCountForm(saved, id(90), scope)).toEqual(form);
    expect(readCountForm(saved, id(91), scope)).toBeNull();
    expect(saveCountForm({ ...saved, setItem: () => {} }, { ...form, sealedTargets: { [id(30)]: "4" } })).toBe(false);
  });
});

import { readServiceFormSnapshot, saveServiceFormAgainst, serviceFormKey, MAX_SERVICE_FORM_BYTES } from "./service-form";
describe("active service aggregate raw token", () => {
  const initial: ServiceForm = { version: 1, actorUserId: id(90), scope, selectedId: bottle.bottleId, forms: {} };
  it("refuses stale select, edit and explicit clear without erasing another visible window's Y", () => {
    const s = store(); expect(saveServiceForm(s, initial)).toBe(true);
    const a = readServiceFormSnapshot(s, id(90), scope);
    const y: ServiceForm = { ...initial, forms: { [secondBottle.bottleId]: { bottle: secondBottle, action: "waste", amount: "unparsed", reason: "Keep my latest text", preservationMethod: "none", sameBottlePresent: false } } };
    expect(saveServiceForm(s, y)).toBe(true); const raw = s.getItem(serviceFormKey(id(90), scope));
    for (const next of [{ ...initial, selectedId: secondBottle.bottleId }, { ...initial, forms: {} }]) expect(saveServiceFormAgainst(s, a, next)).toBeNull();
    expect(s.getItem(serviceFormKey(id(90), scope))).toBe(raw);
  });
  it("mints the intended token before consuming read and refuses substituted readback", () => {
    const s = store(), a = readServiceFormSnapshot(s, id(90), scope);
    const target = serviceFormKey(id(90), scope), foreign = JSON.stringify({ ...initial, selectedId: secondBottle.bottleId });
    const replaced = { ...s, setItem(key: string) { s.setItem(key, foreign); } };
    expect(saveServiceFormAgainst(replaced, a, initial)).toBeNull(); expect(s.getItem(target)).toBe(foreign);
    expect(saveServiceFormAgainst(s, { ...a }, initial)).toBeNull();
  });
  it("only null is absence; raw bytes are bounded and all 1000 forms are checked", () => {
    const s = store(), target = serviceFormKey(id(90), scope);
    for (const raw of ["", "{", "x".repeat(MAX_SERVICE_FORM_BYTES + 1)]) { s.setItem(target, raw); expect(() => readServiceFormSnapshot(s, id(90), scope)).toThrow(); }
    const forms = Object.fromEntries(Array.from({ length: 1001 }, (_, n) => { const b = { ...bottle, bottleId: id(n + 1000) }; return [b.bottleId, { bottle: b, action: "", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" }]; }));
    s.setItem(target, JSON.stringify({ ...initial, forms })); expect(() => readServiceFormSnapshot(s, id(90), scope)).toThrow();
  });
});
