import { describe, expect, it } from "vitest";

import { createReadTools, createReadToolRegistry } from "./index";
import { context, fakePorts, OTHER_VENUE } from "./fixtures.test-helper";
import { opsPorts, type OpsData } from "./ops-fakes.test-helper";
import type { VenueSettingsOutput } from "./venue-settings";

const run = async (data: OpsData, ctx = context()) => {
  const result = await createReadToolRegistry(opsPorts(data).ports).run(ctx, "venue_settings", {});
  return { ...result, data: result.data as VenueSettingsOutput };
};

describe("venue_settings", () => {
  it("returns the chosen values with a cited version and whether this person may edit", async () => {
    const { data, evidence } = await run({ settings: { canEdit: true } });
    expect(data).toMatchObject({ timeZone: "Europe/Paris", dayStartHour: 4, youCanEdit: true, notChosen: [] });
    expect(evidence).toHaveLength(1);
    expect(data.evidenceIds).toEqual([`${evidence[0].kind}:${evidence[0].id}`]);
  });

  it("names a value nobody chose instead of filling one in, midnight included", async () => {
    const { data } = await run({ settings: { timeZone: null, dayStartHour: null } });
    expect(data).toMatchObject({ timeZone: null, dayStartHour: null, notChosen: ["timeZone", "dayStartHour"] });
    const midnight = await run({ settings: { dayStartHour: 0 } });
    expect(midnight.data).toMatchObject({ dayStartHour: 0, notChosen: [] });
  });

  it("never carries the currency or any money-shaped key", async () => {
    const { data } = await run({}, context({ canSeeCost: false }));
    expect(JSON.stringify(data)).not.toMatch(/cost|price|amount|currency/i);
  });

  it("needs can_view_catalog and its port, refuses a foreign row and reports a failed read", async () => {
    await expect(run({}, context({ capabilities: [] }))).rejects.toMatchObject({ code: "forbidden" });
    expect(createReadTools(fakePorts().ports).map((tool) => tool.name)).not.toContain("venue_settings");
    await expect(run({ settings: { venueId: OTHER_VENUE } })).rejects.toMatchObject({ code: "scope_mismatch" });
    await expect(run({ failOps: true })).rejects.toMatchObject({ code: "unavailable" });
  });
});
