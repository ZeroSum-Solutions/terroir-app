import { describe, expect, it, vi } from "vitest";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SetupUnavailable } from "@/adapters/pilot/setup/onboarding";

import { readVenueSettings, saveVenueSettings, venueCurrencyReader, VenueSettingsRefusal } from "./venue-settings";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { businessId: id(1), venueId: id(2) };
const stored = { version: 1, ...scope, settingsVersion: 0, timeZone: null, dayStartHour: null, currency: null, updatedAt: null, canEdit: true, recordedCurrencies: [] };
const values = { timeZone: "Europe/Paris", dayStartHour: 5, currency: "EUR" } as const;
const input = { requestKey: id(9), ...scope, expectedVersion: 0, settings: values };
const saved = { version: 1, kind: "venue_settings", ...scope, settingsVersion: 1, ...values, outcome: "saved", replayed: false };
const failure = (code: string, message: string) => ({ data: null, error: { code, message } });
const database = (...answers: unknown[]) => {
  const rpc = vi.fn();
  for (const answer of answers) rpc.mockResolvedValueOnce(answer);
  return { rpc, client: { rpc } as unknown as ReceivingDb };
};
const quick = { pause: async () => {} };

describe("venue settings adapter", () => {
  it("reads one venue and names no account", async () => {
    const { rpc, client } = database({ data: stored, error: null });
    expect(await readVenueSettings(client, scope)).toEqual(stored);
    expect(rpc).toHaveBeenCalledWith("pilot_read_venue_settings", { p_business_id: id(1), p_venue_id: id(2) });
  });
  it("sends a save with its version and key, and sends the same one again while the database is busy", async () => {
    const { rpc, client } = database(failure("40001", "SCOPE_GRANTS_RETRY_TRANSACTION"), { data: saved, error: null });
    expect(await saveVenueSettings(client, input, quick)).toEqual(saved);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
    expect(rpc).toHaveBeenLastCalledWith("pilot_setup_save_venue_settings", { p_request_key: id(9), p_business_id: id(1), p_venue_id: id(2), p_expected_version: 0, p_settings: values });
  });
  it.each([["PT409", "VENUE_SETTINGS_STALE"], ["55000", "VENUE_CURRENCY_IN_USE"], ["42501", "SETUP_NOT_OWNER"]])("reports %s %s once, without trying again", async (code, message) => {
    const { rpc, client } = database(failure(code, message));
    await expect(saveVenueSettings(client, input, quick)).rejects.toEqual(new VenueSettingsRefusal(message as "SETUP_NOT_OWNER"));
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("does not guess when the answer is unknown", async () => {
    await expect(readVenueSettings(database(failure("XX000", "boom")).client, scope)).rejects.toBeInstanceOf(SetupUnavailable);
    await expect(readVenueSettings(database({ data: { ...stored, currency: undefined }, error: null }).client, scope)).rejects.toBeInstanceOf(SetupUnavailable);
    const busy = database(...Array.from({ length: 5 }, () => failure("40001", "x")));
    await expect(saveVenueSettings(busy.client, input, quick)).rejects.toMatchObject({ retryable: true });
    expect(busy.rpc).toHaveBeenCalledTimes(4);
  });
  it.each<[string, object]>([["another venue", { venueId: id(3) }], ["other values", { currency: "USD" }], ["an impossible version", { settingsVersion: 7 }]])("does not take %s as proof of a save", async (_name, change) => {
    await expect(saveVenueSettings(database({ data: { ...saved, ...change }, error: null }).client, input, quick)).rejects.toMatchObject({ name: "SetupUnavailable", retryable: false });
  });
  it.each([{ venueId: id(3) }, { businessId: id(3) }])("does not answer with the settings of another place %j", async (change) => {
    await expect(readVenueSettings(database({ data: { ...stored, ...change }, error: null }).client, scope)).rejects.toBeInstanceOf(SetupUnavailable);
  });
  it("answers the currency port with the stored currency, not set, or a failure", async () => {
    expect(await venueCurrencyReader(database({ data: { ...stored, currency: "GBP", settingsVersion: 1 }, error: null }).client)(scope)).toEqual({ kind: "set", currency: "GBP" });
    expect(await venueCurrencyReader(database({ data: stored, error: null }).client)(scope)).toEqual({ kind: "not_set" });
    await expect(venueCurrencyReader(database(failure("42501", "VENUE_SETTINGS_DENIED")).client)(scope)).rejects.toBeInstanceOf(VenueSettingsRefusal);
  });
});
