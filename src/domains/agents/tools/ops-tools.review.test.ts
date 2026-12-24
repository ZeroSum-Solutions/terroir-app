import { describe, expect, it } from "vitest";

import { createReadToolRegistry } from "./index";
import { BUSINESS, bottle, context, id, lot, VENUE } from "./fixtures.test-helper";
import { untrustedNote } from "./losses-summary";
import { lossEntry, opsPorts, type OpsData } from "./ops-fakes.test-helper";

const call = async (tool: string, data: OpsData) => createReadToolRegistry(opsPorts(data).ports).run(context(), tool, {});

describe("ops read tools review fixes", () => {
  it("names an opening in UTC even when the stored time carries an offset", async () => {
    const result = await call("open_bottle_age", {
      stock: { lots: [lot(1, 1, 2)], bottles: [bottle(1, 1, 1, "open", 400)] },
      openings: [{ businessId: BUSINESS, venueId: VENUE, bottleId: id(501), openedAt: "2026-06-12T00:30:00+02:00" }],
    });
    expect(result.evidence[0].label).toContain("opened 2026-06-11 UTC");
  });

  it("reads an opening row of null as unknown", async () => {
    await expect(call("open_bottle_age", {
      stock: { lots: [lot(1, 1, 2)], bottles: [bottle(1, 1, 1, "open", 400)] }, openings: [{ businessId: BUSINESS, venueId: VENUE, bottleId: id(501), openedAt: null }],
    })).resolves.toMatchObject({ data: { bottles: [{ state: "unknown" }] } });
  });

  it("cites the read when there are no places, even with permissions", async () => {
    const result = await call("venue_places", { places: [], permissions: { managePlaces: true, placeSealed: false } });
    expect(result.evidence.map((ref) => ref.kind)).toEqual(["places_read"]);
    expect(result.read).toBe("empty");
    expect(result.data).toMatchObject({ youCan: { addPlaces: true } });
  });

  it("clips a note without splitting a surrogate pair and flattens NEL", () => {
    const note = untrustedNote(`a\u0085b ${"😀".repeat(200)}`) as string;
    expect(note).not.toContain("\u0085");
    expect(note).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });

  it("orders losses that share a time by event id, newest first", async () => {
    const same = "2026-06-12T10:00:00.000Z";
    const result = await call("losses_summary", { losses: { entries: [lossEntry(1, { occurredAt: same }), lossEntry(2, { occurredAt: same })], entryCount: 2 } });
    expect((result.data as { entries: { eventId: string }[] }).entries.map((row) => row.eventId)).toEqual([id(1302), id(1301)]);
  });
});
