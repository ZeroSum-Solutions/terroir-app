import { describe, expect, it } from "vitest";

import { currencyCanBeCleared, currencyChoices, venueSettingsSchema } from "./contract";
import { venueCurrencyOf } from "./currency-port";
import { matchesSave, saveVenueSettingsRequestSchema } from "./save-request";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const settings = { timeZone: "Europe/Paris", dayStartHour: 0, currency: "EUR" };
const request = { requestKey: id(1), businessId: id(2), venueId: id(3), expectedVersion: 0, settings };

describe("venue settings contract", () => {
  it("accepts chosen values, midnight, and values nobody chose", () => {
    expect(saveVenueSettingsRequestSchema.parse(request)).toEqual(request);
    const none = { ...request, settings: { timeZone: null, dayStartHour: null, currency: null } };
    expect(saveVenueSettingsRequestSchema.parse(none)).toEqual(none);
  });
  it.each<[string, unknown]>([
    ["a missing value", { ...request, settings: { timeZone: null, dayStartHour: null } }],
    ["an extra value", { ...request, settings: { ...settings, venueName: "x" } }],
    ["UTC", { ...request, settings: { ...settings, timeZone: "UTC" } }],
    ["hour 24", { ...request, settings: { ...settings, dayStartHour: 24 } }],
    ["half an hour", { ...request, settings: { ...settings, dayStartHour: 5.5 } }],
    ["a currency costs cannot use", { ...request, settings: { ...settings, currency: "XXX" } }],
    ["no version", { ...request, expectedVersion: undefined }],
    ["a named account", { ...request, accountId: id(4) }],
  ])("refuses %s", (_name, value) => {
    expect(saveVenueSettingsRequestSchema.safeParse(value).success).toBe(false);
  });
  it("reads a venue with nothing set without adding anything", () => {
    const read = { version: 1, businessId: id(2), venueId: id(3), settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: false, recordedCurrencies: null };
    expect(venueSettingsSchema.parse(read)).toEqual(read);
    expect(venueSettingsSchema.safeParse({ ...read, currency: undefined }).success).toBe(false);
  });
  it("keeps 'not set' as an answer in the currency port", () => {
    expect(venueCurrencyOf({ currency: null })).toEqual({ kind: "not_set" });
    expect(venueCurrencyOf({ currency: "JPY" })).toEqual({ kind: "set", currency: "JPY" });
  });
});

describe("whether an answer belongs to a save", () => {
  const sent = saveVenueSettingsRequestSchema.parse({ ...request, expectedVersion: 2 });
  const answer = { version: 1, kind: "venue_settings", businessId: id(2), venueId: id(3), settingsVersion: 3, ...sent.settings, outcome: "saved", replayed: false } as const;
  it("accepts the next version when saved, and the same version when nothing changed", () => {
    expect(matchesSave(sent, answer)).toBe(true);
    expect(matchesSave(sent, { ...answer, replayed: true })).toBe(true);
    expect(matchesSave(sent, { ...answer, outcome: "unchanged", settingsVersion: 2 })).toBe(true);
  });
  it.each<[string, object]>([
    ["another business", { businessId: id(8) }], ["another venue", { venueId: id(8) }], ["another zone", { timeZone: "Europe/Rome" }],
    ["another hour", { dayStartHour: 5 }], ["another currency", { currency: "USD" }], ["a currency nobody chose", { currency: null }],
    ["a skipped version", { settingsVersion: 4 }], ["the old version as saved", { settingsVersion: 2 }], ["a new version as unchanged", { outcome: "unchanged" }],
  ])("refuses %s", (_name, change) => {
    expect(matchesSave(sent, { ...answer, ...change })).toBe(false);
  });
});

describe("whether an answer fits what was stored before", () => {
  const sent = saveVenueSettingsRequestSchema.parse({ ...request, expectedVersion: 2 });
  const same = sent.settings, other = { ...same, dayStartHour: same.dayStartHour === 5 ? 6 : 5 };
  const saved = { version: 1, kind: "venue_settings", businessId: id(2), venueId: id(3), settingsVersion: 3, ...sent.settings, outcome: "saved", replayed: false } as const;
  const unchanged = { ...saved, settingsVersion: 2, outcome: "unchanged" } as const;
  it("believes a change only when there was one", () => {
    expect([matchesSave(sent, saved, other), matchesSave(sent, unchanged, same)]).toEqual([true, true]);
    expect([matchesSave(sent, unchanged, other), matchesSave(sent, saved, same)]).toEqual([false, false]);
  });
});

describe("which currency can be chosen", () => {
  it("any, while nothing is recorded", () => {
    expect(currencyChoices("USD", [])).toHaveLength(7);
    expect(currencyCanBeCleared("USD", [])).toBe(true);
  });
  it("first only one that is recorded, even when two are", () => {
    expect(currencyChoices(null, ["USD"])).toEqual(["USD"]);
    expect(currencyChoices(null, ["EUR", "USD"])).toEqual(["USD", "EUR"]);
    expect(currencyChoices(null, ["CHF"])).toEqual([]);
  });
  it("then no other while another currency is recorded", () => {
    expect(currencyChoices("USD", ["USD"])).toEqual(["USD"]);
    expect(currencyChoices("USD", ["EUR", "USD"])).toEqual(["USD"]);
    expect(currencyCanBeCleared("USD", ["USD"])).toBe(false);
  });
  it("lets an owner correct a wrong choice: the venue may move to the one currency all its costs are in", () => {
    expect(currencyChoices("USD", ["EUR"])).toEqual(["USD", "EUR"]);
    expect(currencyChoices("USD", ["EUR", "GBP"])).toEqual(["USD"]);
  });
});
